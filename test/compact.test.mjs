import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn} from 'node:child_process'

for (const fail of [false, true]) {
  test('compact ' + (fail ? 'preserves history on failure' : 'replaces history with a summary'), async t => {
    const requests = []
    const provider = createServer(async (req, res) => {
      let body = ''
      req.setEncoding('utf8')
      for await (const part of req) body += part
      requests.push(JSON.parse(body))
      if (fail && requests.length === 2) {
        res.writeHead(400)
        res.end()
        return
      }
      const content = ['first reply', 'short recap', 'last reply'][requests.length - 1]
      res.end(JSON.stringify({choices: [{message: {role: 'assistant', content}}]}))
    })
    t.after(() => provider.close())
    provider.listen(0, '127.0.0.1')
    await once(provider, 'listening')
    const child = spawn('./prigh', [], {
      timeout: 15000, env: {PATH: process.env.PATH, OPENAI_API_KEY: 'test',
        OPENAI_BASE_URL: 'http://127.0.0.1:' + provider.address().port + '/v1'}
    })
    let errors = ''
    child.stderr.on('data', chunk => {errors += chunk})
    child.stdin.end('original question\n/compact\ncontinue\n/quit\n')
    const [code] = await once(child, 'exit')
    assert.equal(code, 0, errors)
    assert.equal(requests.length, 3)
    assert.equal(requests[1].tools, undefined)
    assert.ok(requests[2].tools.length)
    const history = requests[2].messages.map(m => m.content)
    assert.equal(history.at(-1), 'continue')
    assert.equal(history.includes('first reply'), fail)
    assert.equal(history.includes('original question'), fail)
    assert.equal(history.includes('short recap'), !fail)
  })
}
