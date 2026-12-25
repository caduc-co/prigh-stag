import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { symlinkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

function echoAgent(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'acp-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  symlinkSync(new URL('../dist/acp.mjs', import.meta.url), join(cwd, 'acp.mjs'))
  writeFileSync(join(cwd, 'agent.mjs'), `
    import { readFileSync, writeSync } from 'node:fs'
    import assert from 'node:assert/strict'
    assert.equal(process.env.PRIGH_FAUX, '1')
    assert.equal(process.env.PRIGH_WORKSPACE, process.cwd())
    const input = readFileSync(0, 'utf8')
    assert.equal(input.split('\\n').length, 2)
    const history = JSON.parse(input)
    switch (history.at(-1).content) {
      case 'buffered':
        assert.equal(process.env.PRIGH_STREAM, '0')
        console.log('buffered')
        break
      case 'live':
      case 'broken':
        assert.equal(process.env.PRIGH_STREAM, '1')
        writeSync(3, '{"delta":"partial"}\\n')
        if (history.at(-1).content === 'broken') process.exit(7)
        setTimeout(() => process.exit(1), 5000)
        break
      case 'stream': {
        assert.equal(process.env.PRIGH_STREAM, '1')
        writeSync(3, 'bad\\n{"delta":2}\\n{"delta":"x","extra":true}\\n')
        writeSync(3, Buffer.from('{"delta":"\\xff"}\\n', 'latin1'))
        const data = Buffer.from('{"delta":"checking\\\\n"}\\n{"delta":"🌏"}\\n{"delta":" done"}\\n')
        const split = data.indexOf('🌏') + 1
        writeSync(3, data.subarray(0, split))
        writeSync(3, data.subarray(split))
        console.log('🌏 done')
        break
      }
      case 'tail':
        writeSync(3, '{"delta":"first"}\\n{"delta":"unfinished"}')
        console.log('first second')
        break
      case 'limit':
        assert.equal(history.at(-1).images.reduce((n, url) =>
          n + Buffer.from(url.split(',')[1], 'base64').length, 0), 3 * 1024 * 1024)
        process.stdout.write('ok')
        break
      case 'wait': setTimeout(() => process.exit(1), 5000); break
      case 'fail': process.exit(7)
      default: process.stdout.write(JSON.stringify(history))
    }
  `)
  let child, lines
  function start(workspace = '', stream) {
    child = spawn(process.execPath, [join(cwd, 'acp.mjs')], {
      env: { ...process.env, PRIGH_FAUX: '1', PRIGH_HOME: cwd, PRIGH_WORKSPACE: workspace, PRIGH_STREAM: stream },
      stdio: ['pipe', 'pipe', 'inherit']
    })
    lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  }
  start()
  t.after(() => child.kill())
  const send = (id, method, params = {}) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  async function read(id) {
    const msg = JSON.parse((await lines.next()).value)
    assert.equal(msg.jsonrpc, '2.0')
    assert.equal(msg.id, id)
    return msg
  }
  async function shutdown() {
    child.stdin.end()
    assert.deepEqual(await once(child, 'close'), [0, null])
  }
  return { cwd, send, read, start, shutdown, child }
}

test('ACP stdio and agent subprocess contract', { timeout: 120000 }, async t => {
  const { cwd, send, read, start, shutdown, child } = echoAgent(t)
  child.stdin.write('{\n')
  assert.equal((await read(null)).error.code, -32700)
  send(0, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  const init = (await read(0)).result
  assert.equal(init.protocolVersion, 1)
  assert.equal(init.agentCapabilities.loadSession, true)
  assert.deepEqual(init.agentCapabilities.promptCapabilities, {
    image: true, embeddedContext: true, audio: false
  })
  assert.deepEqual(init.agentCapabilities.sessionCapabilities, { list: {}, resume: {}, close: {} })
  send(1, 'session/new', { cwd, mcpServers: [] })
  const { sessionId } = (await read(1)).result
  assert.equal(typeof sessionId, 'string')
  function prompt(id, ...parts) {
    send(id, 'session/prompt', { sessionId, prompt: parts.map(text => ({ type: 'text', text })) })
  }
  async function turn(id, history) {
    const event = await read()
    assert.equal(event.method, 'session/update')
    const text = JSON.stringify(history)
    assert.deepEqual(event.params, { sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }
    } })
    assert.equal((await read(id)).result.stopReason, 'end_turn')
    return { role: 'assistant', content: text }
  }
  prompt('a', 'hello', '🌏')
  const first = { role: 'user', content: 'hello\n🌏' }
  const answer = await turn('a', [first])
  prompt(3, 'wait')
  prompt(4, 'busy')
  assert.equal((await read(4)).error.code, -32000)
  send(undefined, 'session/cancel', { sessionId })
  assert.equal((await read(3)).result.stopReason, 'cancelled')
  prompt(5, 'fail')
  assert.equal((await read(5)).error.code, -32603)
  prompt(6, 'next')
  const history = [first, answer, { role: 'user', content: 'next' }]
  history.push(await turn(6, history))
  const png = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }
  const jpeg = { type: 'image', mimeType: 'image/jpeg', data: '/9j/2Q==' }
  const resource = fields => ({ type: 'resource', resource: { uri: 'file:///example', ...fields } })
  const blocks = (id, ...prompt) => send(id, 'session/prompt', { sessionId, prompt })
  for (const bad of [
    [{ ...png, data: png.data + '?' }], [{ ...png, data: jpeg.data }], [{ ...png, data: '' }], [{ ...png, mimeType: 'image/gif' }],
    [resource({ blob: 'AQ==' })], [png, jpeg, png, jpeg], [{ type: 'audio' }]
  ]) {
    blocks('bad', { type: 'text', text: 'keep' }, ...bad)
    assert.equal((await read('bad')).error.code, -32602)
  }
  blocks('mixed', { type: 'text', text: 'look' }, png, resource({ text: '🌏' }),
    resource({ mimeType: jpeg.mimeType, blob: jpeg.data }))
  const url = image => 'data:' + image.mimeType + ';base64,' + image.data
  history.push({ role: 'user', content: 'look\n🌏', images: [url(png), url(jpeg)] })
  history.push(await turn('mixed', history))
  blocks('image', jpeg)
  history.push({ role: 'user', content: '', images: [url(jpeg)] })
  history.push(await turn('image', history))
  send(7, 'session/prompt', { sessionId: 'missing', prompt: [] })
  assert.equal((await read(7)).error.code, -32602)
  send(8, 'unknown')
  assert.equal((await read(8)).error.code, -32601)
  await shutdown()

  start()
  send(9, 'session/list', { cwd: tmpdir() })
  assert.deepEqual((await read(9)).result.sessions, [])
  send(10, 'session/load', { cwd: tmpdir(), sessionId })
  assert.equal((await read(10)).error.code, -32602)
  send(11, 'session/list', { cwd })
  const listed = (await read(11)).result.sessions
  assert.equal(listed.length, 1)
  assert.equal(listed[0].sessionId, sessionId)
  assert.equal(listed[0].title, 'hello')
  assert.equal(listed[0].cwd, cwd)
  assert.ok(Date.parse(listed[0].updatedAt))
  send(12, 'session/load', { cwd, sessionId })
  for (const { role, content, images = [] } of history) {
    const chunks = content ? [{ type: 'text', text: content }] : []
    for (const src of images) chunks.push(src === url(png) ? png : jpeg)
    for (const chunk of chunks) {
      const event = await read()
      assert.equal(event.method, 'session/update')
      assert.deepEqual(event.params, { sessionId, update: {
        sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
        content: chunk
      } })
    }
  }
  assert.deepEqual((await read(12)).result, {})
  prompt(13, 'wait')
  send('wrong', 'session/load', { cwd: tmpdir(), sessionId })
  assert.equal((await read('wrong')).error.code, -32602)
  send(14, 'session/load', { cwd, sessionId })
  assert.equal((await read(14)).error.code, -32000)
  send(15, 'session/cancel', { sessionId })
  assert.equal((await read(13)).result.stopReason, 'cancelled')
  assert.deepEqual((await read(15)).result, {})
  prompt(16, 'continued')
  history.push({ role: 'user', content: 'continued' })
  history.push(await turn(16, history))
  const big = extra => {
    const bytes = Buffer.alloc(3 * 1024 * 1024 - 12 + extra)
    Buffer.from(png.data, 'base64').copy(bytes)
    return { ...png, data: bytes.toString('base64') }
  }
  blocks('over', big(1), png, jpeg)
  assert.equal((await read('over')).error.code, -32602)
  blocks('limit', { type: 'text', text: 'limit' }, big(0), png, jpeg)
  assert.equal((await read()).params.update.content.text, 'ok')
  assert.equal((await read('limit')).result.stopReason, 'end_turn')
  await shutdown()

  start(tmpdir())
  send('empty', 'session/new')
  const empty = (await read('empty')).result
  assert.notEqual(empty.sessionId, sessionId)
  send('default', 'session/list')
  assert.deepEqual((await read('default')).result.sessions.map(s => s.sessionId), [empty.sessionId])
  send(17, 'session/list', { cwd })
  assert.equal((await read(17)).error.code, -32602)
  send(18, 'session/load', { cwd, sessionId })
  assert.equal((await read(18)).error.code, -32602)
  await shutdown()
})

test('ACP ordered replay, silent resume and isolated close across two sessions', { timeout: 15000 }, async t => {
  const { cwd, send, read, shutdown, start } = echoAgent(t)
  async function create(id) {
    send(id, 'session/new', { cwd })
    return (await read(id)).result.sessionId
  }
  const a = await create(1)
  const b = await create(2)
  assert.notEqual(a, b)
  const history = new Map([[a, []], [b, []]])
  function prompt(id, sessionId, text) {
    send(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  }
  async function chunk(sessionId, { role, content }) {
    const event = await read()
    assert.equal(event.method, 'session/update')
    assert.deepEqual(event.params, { sessionId, update: {
      sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
      content: { type: 'text', text: content }
    } })
  }
  async function turn(id, sessionId, text) {
    prompt(id, sessionId, text)
    const messages = history.get(sessionId)
    messages.push({ role: 'user', content: text })
    const answer = { role: 'assistant', content: JSON.stringify(messages) }
    await chunk(sessionId, answer)
    assert.equal((await read(id)).result.stopReason, 'end_turn')
    messages.push(answer)
  }
  await turn(3, a, 'alpha')
  await turn(4, b, 'beta')
  await turn(5, a, 'second')
  await shutdown()
  start()
  send(6, 'session/list', { cwd })
  assert.deepEqual((await read(6)).result.sessions.map(s => [s.sessionId, s.title]),
    [[a, 'alpha'], [b, 'beta']])
  send(7, 'session/resume', { cwd, sessionId: b })
  assert.deepEqual((await read(7)).result, {})
  send(8, 'session/load', { cwd, sessionId: a })
  for (const message of history.get(a)) await chunk(a, message)
  assert.deepEqual((await read(8)).result, {})
  await turn(9, a, 'after load')
  prompt(10, a, 'wait')
  send(11, 'session/close', { sessionId: a })
  assert.equal((await read(10)).result.stopReason, 'cancelled')
  assert.deepEqual((await read(11)).result, {})
  prompt(12, a, 'closed')
  assert.equal((await read(12)).error.code, -32602)
  send(13, 'session/resume', { cwd, sessionId: a })
  assert.deepEqual((await read(13)).result, {})
  await turn(14, a, 'after resume')
  send(15, 'session/close', { sessionId: a })
  assert.deepEqual((await read(15)).result, {})
  await turn(16, b, 'still open')
  await shutdown()
})

test('ACP streams live deltas, saves only completed stdout and honours opt-out', { timeout: 15000 }, async t => {
  const { cwd, send, read, shutdown, start } = echoAgent(t)
  send(1, 'session/new', { cwd })
  const { sessionId } = (await read(1)).result
  const prompt = text => send(text, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  async function chunk(text, sessionUpdate = 'agent_message_chunk') {
    const event = await read()
    assert.equal(event.method, 'session/update')
    assert.deepEqual(event.params, { sessionId, update: { sessionUpdate, content: { type: 'text', text } } })
  }

  // The child waits for cancellation, so this chunk must arrive before exit.
  prompt('live')
  await chunk('partial')
  send(undefined, 'session/cancel', { sessionId })
  assert.equal((await read('live')).result.stopReason, 'cancelled')
  prompt('broken')
  await chunk('partial')
  assert.equal((await read('broken')).error.code, -32603)
  prompt('stream')
  await chunk('checking\n')
  await chunk('🌏')
  await chunk(' done')
  assert.equal((await read('stream')).result.stopReason, 'end_turn')
  prompt('tail')
  await chunk('first')
  await chunk(' second')
  assert.equal((await read('tail')).result.stopReason, 'end_turn')
  await shutdown()

  start(cwd, '0')
  send(2, 'session/load', { cwd, sessionId })
  await chunk('stream', 'user_message_chunk')
  await chunk('🌏 done')
  await chunk('tail', 'user_message_chunk')
  await chunk('first second')
  assert.deepEqual((await read(2)).result, {})
  prompt('buffered')
  await chunk('buffered')
  assert.equal((await read('buffered')).result.stopReason, 'end_turn')
  await shutdown()
})

test('ACP edit permission over fd 4', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'acp-approval-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  symlinkSync(new URL('../dist/acp.mjs', import.meta.url), join(cwd, 'acp.mjs'))
  writeFileSync(join(cwd, 'timer.mjs'), `
    const schedule = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms) => schedule(fn, ms === 300000 ? 1500 : ms)
  `)
  writeFileSync(join(cwd, 'agent.mjs'), `
    import { readFileSync, readSync, writeFileSync } from 'node:fs'
    import assert from 'node:assert/strict'
    assert.equal(process.env.PRIGH_APPROVAL_FD, '4')
    assert.equal(process.env.PRIGH_INTERACTIVE, undefined)
    const prompt = JSON.parse(readFileSync(0)).at(-1).content
    const preview = prompt === 'large' ? '🌏'.repeat(65536) : prompt
    const id = crypto.randomUUID()
    writeFileSync(4, JSON.stringify({ id, preview }) + '\\n')
    const b = Buffer.alloc(1)
    let line = ''
    while (readSync(4, b) && b[0] !== 10) line += b.toString()
    const result = JSON.parse(line)
    assert.equal(result.id, id)
    assert.equal(typeof result.allow, 'boolean')
    writeFileSync(3, '{"delta":"decision: "}\\n')
    process.stdout.write('decision: ' + result.allow)
  `)
  const child = spawn(process.execPath, ['--import', join(cwd, 'timer.mjs'), join(cwd, 'acp.mjs')], {
    env: { ...process.env, PRIGH_INTERACTIVE: '1', PRIGH_STREAM: '1', PRIGH_HOME: cwd, PRIGH_WORKSPACE: cwd },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await lines.next()).value)
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  send({ id: 1, method: 'session/new', params: { cwd } })
  const { sessionId } = (await read()).result
  async function ask(id, text = 'edit\n🌏') {
    send({ id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } })
    const event = await read()
    assert.equal(event.method, 'session/update')
    const { update } = event.params
    assert.equal(update.sessionUpdate, 'tool_call')
    assert.equal(update.kind, 'edit')
    assert.equal(update.status, 'pending')
    assert.equal(update.content[0].content.text, text === 'large' ? '🌏'.repeat(65536) : text)
    const req = await read()
    assert.equal(req.method, 'session/request_permission')
    assert.equal(req.params.sessionId, sessionId)
    assert.equal(req.params.toolCall.toolCallId, update.toolCallId)
    assert.deepEqual(req.params.options.map(o => o.kind), ['allow_once', 'reject_once'])
    return req
  }
  const selected = optionId => ({ result: { outcome: { outcome: 'selected', optionId } } })
  const stale = await ask(2)
  send({ method: 'session/cancel', params: { sessionId } })
  assert.equal((await read()).params.update.status, 'failed')
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 2, result: { stopReason: 'cancelled' } })
  const closed = await ask('closing')
  send({ id: 'close', method: 'session/close', params: { sessionId } })
  assert.deepEqual((await read()).params.update, {
    sessionUpdate: 'tool_call_update', toolCallId: closed.params.toolCall.toolCallId, status: 'failed'
  })
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 'closing', result: { stopReason: 'cancelled' } })
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 'close', result: {} })
  send({ id: 'resume', method: 'session/resume', params: { sessionId, cwd } })
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 'resume', result: {} })
  let id = 3
  for (const response of [selected('allow_once'), selected('reject_once'), selected('unknown'),
    { result: { outcome: { outcome: 'cancelled' } } }, { result: {} },
    { error: { code: -32601, message: 'unsupported' } }, null]) {
    const req = await ask(id, id === 3 ? 'large' : undefined)
    send({ id: stale.id, ...selected('allow_once') })
    send({ id: closed.id, ...selected('allow_once') })
    if (response) send({ id: req.id, ...response })
    const allow = id === 3
    assert.deepEqual((await read()).params.update, {
      sessionUpdate: 'tool_call_update', toolCallId: req.params.toolCall.toolCallId,
      status: allow ? 'completed' : 'failed'
    })
    assert.equal((await read()).params.update.content.text, 'decision: ')
    assert.equal((await read()).params.update.content.text, String(allow))
    assert.deepEqual(await read(), { jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    id++
  }
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
})
