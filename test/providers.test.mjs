import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' reads a workspace file and returns the final response', async t => {
    const workspace = mkdtempSync(join(tmpdir(), 'prigh-provider-'))
    writeFileSync(join(workspace, 'example.txt'), 'sample λ')
    writeFileSync(join(workspace, 'AGENTS.md'), 'Use Australian English')
    const requests = []
    const anthropic = provider === 'anthropic'
    const mock = createServer(async (req, res) => {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) raw += chunk
      requests.push({url: req.url, body: JSON.parse(raw)})
      const first = requests.length === 1
      const input = {path: 'example.txt'}
      const message = first
        ? {role: 'assistant', content: null, tool_calls: [
            {id: 'call_1', type: 'function', function: {name: 'read', arguments: JSON.stringify(input)}}
          ]}
        : {role: 'assistant', content: 'Done'}
      const content = first
        ? [{type: 'tool_use', id: 'call_1', name: 'read', input}]
        : [{type: 'text', text: 'Done'}]
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(anthropic ? {content, stop_reason: first ? 'tool_use' : 'end_turn'}
        : {choices: [{message, finish_reason: first ? 'tool_calls' : 'stop'}]}))
    })
    t.after(() => {
      mock.close()
      rmSync(workspace, {recursive: true, force: true})
    })
    mock.listen(0, '127.0.0.1')
    await once(mock, 'listening')
    const prefix = provider.toUpperCase()
    const {stdout} = await promisify(execFile)('./prigh', ['-cwd', workspace, 'read the example'], {
      timeout: 15000,
      env: {PATH: process.env.PATH, PRIGH_PROVIDER: provider,
        [prefix + '_API_KEY']: 'test-only',
        [prefix + '_BASE_URL']: 'http://127.0.0.1:' + mock.address().port + '/v1'}
    })
    assert.equal(stdout.trim(), 'Done')
    assert.equal(requests.length, 2)
    assert.equal(requests[0].url, anthropic ? '/v1/messages' : '/v1/chat/completions')
    const first = requests[0].body
    assert.match(anthropic ? first.system : first.messages[0].content, /Use Australian English/)
    const last = requests[1].body.messages.at(-1)
    assert.equal(anthropic ? last.content[0].content : last.content, 'sample λ')
  })
}
