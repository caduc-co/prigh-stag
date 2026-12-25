import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'

const done = {tool_calls: [{index: 0, id: 'complete', type: 'function',
  function: {name: 'goal_complete', arguments: '{"summary":"verified"}'}}]}
const hasGoal = req => !!req.tools?.some(t => t.function.name === 'goal_complete')
const last = req => req.messages.at(-1).content

async function run(t, lines, reply = () => ({content: 'working'}), {tty = false, args = []} = {}) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    requests.push(request)
    const message = requests.length > 25 ? null : reply(requests.length)
    if (!message) return res.end('{}')
    if (request.stream) {
      res.writeHead(200, {'Content-Type': 'text/event-stream'})
      res.end('data: ' + JSON.stringify({choices: [{delta: message}]}) + '\n\ndata: [DONE]\n\n')
    } else res.end(JSON.stringify({choices: [{message}]}))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const child = spawn(tty ? 'script' : process.execPath, tty
    ? ['-qefc', 'exec node dist/terminal.mjs', '/dev/null']
    : ['dist/terminal.mjs', ...args], {
    timeout: 30000,
    env: {PATH: process.env.PATH, SHELL: '/bin/sh', PRIGH_GOAL: '1', PRIGH_MODE: 'chat',
      PRIGH_PROVIDER: 'openai', OPENAI_API_KEY: 'test',
      OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port}
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.stdin.end([...lines, '/quit', ''].join('\n'))
  const [code] = await once(child, 'close')
  assert.equal(code, 0, output)
  return {requests, output}
}

test('explicit goals stream through continuation and tool completion only', async t => {
  const {requests, output} = await run(t,
    ['/goal check it', '/goal', '/goal off', '/goal resume', 'ordinary'],
    n => n === 2 ? done : {content: n === 1 ? 'progress' : 'ordinary reply'}, {tty: true})
  assert.deepEqual(requests.map(hasGoal), [true, true, false], output)
  assert.ok(requests.every(r => r.stream))
  assert.match(last(requests[1]), /continuation 1 of 20.*check it/s)
  assert.equal(requests[1].messages.at(-2).content, 'progress')
  assert.equal(output.match(/progress/g)?.length, 1)
  assert.match(output, /Goal done.*verified/)
  assert.match(output, /No goal to resume/)
})

test('failure stops until explicit resume and excludes failed history', async t => {
  const {requests, output} = await run(t, ['/goal task', 'ordinary', '/goal resume', '/compact'],
    n => [null, null, {content: 'normal'}, done, {content: 'summary'}][n])
  assert.deepEqual(requests.map(hasGoal), [true, false, true, false], output)
  assert.equal(requests[1].messages.length, 1)
  assert.match(last(requests[2]), /task/)
  assert.match(output, /Goal stopped/)
})

test('stop reminders share the hard cap with goals', async t => {
  const {requests, output} = await run(t, ['/remind stop 100 verify', '/goal task', '/new', 'hi'])
  assert.equal(requests.length, 22, output)
  assert.match(last(requests[20]), /continuation 20 of 20.*verify/s)
  assert.match(output, /limit reached/)
  assert.equal(last(requests[21]), 'hi')
  assert.equal(hasGoal(requests[21]), false)
})

test('reminder intervals, default repeats, removal and reset', async t => {
  const {requests, output} = await run(t, ['/remind every 0 invalid', '/remind stop check',
    '/remind every 2 inspect', '/remind', 'start', '/remind rm r1', 'next',
    '/remind off', '/remind stop 1 once', 'again', '/new', 'end'])
  assert.deepEqual(requests.map(last), ['start', '[prigh reminder: r1] check',
    '[prigh reminder: r1] check\n[prigh reminder: r2] inspect', '[prigh reminder: r1] check',
    'next\n[prigh reminder: r2] inspect', 'again', '[prigh reminder: r3] once', 'end'], output)
  assert.ok(!requests.some(hasGoal))
})

test('one-shot arguments never activate commands', async t => {
  const {requests} = await run(t, [], undefined, {args: ['/goal', 'task']})
  assert.deepEqual(requests.map(last), ['/goal task'])
  assert.equal(hasGoal(requests[0]), false)
})
