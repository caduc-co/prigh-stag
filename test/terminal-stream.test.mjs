import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'

const event = content => 'data: ' + JSON.stringify({choices: [{delta: {content}}]}) + '\n\n'
const answer = content => JSON.stringify({choices: [{message: {content}}]})

async function terminal(t, respond, {tty = true, args = [], stream, input, observe, mode = 'chat'} = {}) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    respond(res, requests.length)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const child = spawn(tty ? 'script' : process.execPath,
    tty ? ['-qefc', 'exec node dist/terminal.mjs ' + args.join(' '), '/dev/null']
      : ['dist/terminal.mjs', ...args], {
      timeout: 10000,
      env: {PATH: process.env.PATH, SHELL: '/bin/sh', PRIGH_PROVIDER: 'openai',
        OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port, OPENAI_API_KEY: 'test',
        PRIGH_MODE: mode, PRIGH_STREAM: stream}
    })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk
    observe?.(output)
  })
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.stdin.end(input)
  const [code] = await once(child, 'close')
  assert.equal(code, 0, output)
  return {output, requests}
}

test('TTY shows safe deltas before completion, retains stdout and runs jobs and compact', async t => {
  const first = 'live\x1b[31m\x07\r\x9b✓'
  let pending, released = false
  const {output, requests} = await terminal(t, (res, round) => {
    if (round === 2) return res.end(answer('summary'))
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    pending = res
    res.write(event(first))
  }, {
    input: '/bg echo job-ok\nhello\n/output 1\n/compact\n/quit\n',
    observe(output) {
      if (!released && output.includes('live[31m✓')) {
        released = true
        pending.end(event(' done') + 'data: [DONE]\n\n')
      }
    }
  })
  assert.ok(released, output)
  assert.equal(output.match(/live/g)?.length, 1, output)
  assert.match(output, /live\[31m✓ done/)
  assert.doesNotMatch(output, /[\x1b\x07\x9b]/)
  assert.match(output, /exited 0.*\r?\njob-ok/)
  assert.equal(output.match(/summary/g)?.length, 1)
  assert.deepEqual(requests.map(r => r.stream), [true, undefined])
  assert.equal(requests[1].messages.at(-2).content, first + ' done')
})

test('text before a tool call does not cause the final answer to be repeated', async t => {
  const {output, requests} = await terminal(t, (res, round) => {
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    if (round === 1) {
      const call = {index: 0, id: 'a', type: 'function',
        function: {name: 'read', arguments: JSON.stringify({path: 'agent/stag'})}}
      res.write(event('checking\n'))
      res.write('data: ' + JSON.stringify({choices: [{delta: {tool_calls: [call]}}]}) + '\n\n')
    } else res.write(event('finished'))
    res.end('data: [DONE]\n\n')
  }, {input: 'hello\n/quit\n', mode: 'plan'})
  assert.equal(requests.length, 2, output)
  assert.match(output, /checking/)
  assert.equal(output.match(/finished/g)?.length, 1, output)
})

test('incomplete preview stays visible but never enters history', async t => {
  const {output, requests} = await terminal(t, (res, round) => {
    if (round === 2) return res.end(answer('recovered'))
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    res.end(event('partial'))
  }, {input: 'first\nsecond\n/quit\n'})
  assert.match(output, /partial/)
  assert.match(output, /Turn failed/)
  assert.match(output, /recovered/)
  assert.deepEqual(requests[1].messages, [{role: 'user', content: 'second'}])
})

for (const [name, options] of Object.entries({
  pipe: {tty: false, stream: '1', input: 'hello\n/quit\n'},
  'one-shot': {args: ['hello'], stream: '1'},
  'disabled TTY': {stream: '0', input: 'hello\n/quit\n'}
})) {
  test(name + ' uses buffered replies', async t => {
    const {output, requests} = await terminal(t, res => res.end(answer('buffered')), options)
    assert.deepEqual(requests.map(r => r.stream), [undefined])
    assert.equal(output.match(/buffered/g)?.length, 1)
  })
}
