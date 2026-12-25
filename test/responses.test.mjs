import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const history = [
  {role: 'system', content: 'First'},
  {role: 'system', content: 'Second'},
  {role: 'user', content: 'Earlier'},
  {role: 'assistant', content: 'OK'},
  {role: 'user', content: 'Read both'}
]
const message = (...texts) => ({
  type: 'message', role: 'assistant', content: texts.map(text => ({type: 'output_text', text}))
})
const call = path => ({
  type: 'function_call', id: 'fc_' + path, call_id: 'call_' + path,
  name: 'read', arguments: JSON.stringify({path})
})

async function run(t, replies, mode = 'plan') {
  const dir = mkdtempSync(join(tmpdir(), 'prigh-responses-'))
  writeFileSync(join(dir, 'a'), 'one λ')
  writeFileSync(join(dir, 'b'), 'two')
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    const reply = replies[requests.length]
    requests.push({url: req.url, auth: req.headers.authorization, body: JSON.parse(raw)})
    res.writeHead(reply ? 200 : 500, {'content-type': 'application/json'})
    res.end(JSON.stringify(reply))
  })
  t.after(() => {
    server.close()
    rmSync(dir, {recursive: true, force: true})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const child = spawn(process.execPath, ['dist/agent.mjs'], {
    timeout: 10000,
    env: {PATH: process.env.PATH, PRIGH_WORKSPACE: dir, PRIGH_MODE: mode,
      PRIGH_PROVIDER: 'responses', OPENAI_API_KEY: 'test-only', PRIGH_MODEL: 'test-model',
      PRIGH_STREAM: '1', OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1/'}
  })
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', s => out += s)
  child.stderr.setEncoding('utf8').on('data', s => err += s)
  child.stdin.end(JSON.stringify(history) + '\n')
  const [code] = await once(child, 'close')
  return {code, out, err, requests}
}

test('Responses translates history, tools and multiple calls and outputs', async t => {
  const {code, out, err, requests} = await run(t, [
    {status: 'completed', output: [{type: 'reasoning'}, message('Looking'), call('a'), call('b')]},
    {status: 'completed', output: [message('Done', ' λ'), message('!')]}
  ])
  assert.equal(code, 0, err)
  assert.equal(out.trim(), 'Done λ!')
  assert.equal(requests.length, 2)
  const {url, auth, body} = requests[0]
  assert.equal(url, '/v1/responses')
  assert.equal(auth, 'Bearer test-only')
  assert.equal(body.model, 'test-model')
  assert.equal(body.stream, false)
  assert.equal(body.instructions, 'First\nSecond')
  assert.equal(body.messages, undefined)
  assert.deepEqual(body.input, history.slice(2))
  const read = body.tools.find(tool => tool.name === 'read')
  assert.equal(read.type, 'function')
  assert.equal(read.strict, false)
  assert.equal(read.parameters.properties.path.type, 'string')
  assert.deepEqual(requests[1].body.input, [
    ...body.input, {role: 'assistant', content: 'Looking'},
    ...['a', 'b'].map(path => {
      const {id, ...item} = call(path)
      return item
    }),
    {type: 'function_call_output', call_id: 'call_a', output: 'one λ'},
    {type: 'function_call_output', call_id: 'call_b', output: 'two'}
  ])
})

test('Responses chat omits tools and reports refusal text', async t => {
  const {code, out, err, requests} = await run(t, [
    {output: [{type: 'message', content: [{type: 'refusal', refusal: 'Declined'}]}]}
  ], 'chat')
  assert.equal(code, 0, err)
  assert.equal(out.trim(), 'Declined')
  assert.equal(requests[0].body.tools, undefined)
})

for (const [status, details, expected] of [
  ['failed', {error: {message: 'Model unavailable'}}, /Model unavailable/],
  ['incomplete', {incomplete_details: {reason: 'max_output_tokens'}}, /max_output_tokens/]
]) {
  test('Responses rejects ' + status + ' output before continuing', async t => {
    const {code, out, err, requests} = await run(t, [{status, ...details, output: [call('a')]}])
    assert.equal(code, 1)
    assert.equal(out, '')
    assert.match(err, expected)
    assert.equal(requests.length, 1)
  })
}
