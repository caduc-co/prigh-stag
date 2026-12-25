import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { symlinkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

test('ACP stdio and agent subprocess contract', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'acp-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  symlinkSync(new URL('../dist/acp.mjs', import.meta.url), join(cwd, 'acp.mjs'))
  writeFileSync(join(cwd, 'agent.mjs'), `
    import { readFileSync } from 'node:fs'
    import assert from 'node:assert/strict'
    assert.equal(process.env.PRIGH_FAUX, '1')
    assert.equal(process.env.PRIGH_WORKSPACE, process.cwd())
    const input = readFileSync(0, 'utf8')
    assert.equal(input.split('\\n').length, 2)
    const history = JSON.parse(input)
    switch (history.at(-1).content) {
      case 'wait': setTimeout(() => process.exit(1), 5000); break
      case 'fail': process.exit(7)
      default: process.stdout.write(JSON.stringify(history))
    }
  `)
  let child, lines
  function start(workspace = '') {
    child = spawn(process.execPath, [join(cwd, 'acp.mjs')], {
      env: { ...process.env, PRIGH_FAUX: '1', PRIGH_HOME: cwd, PRIGH_WORKSPACE: workspace },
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
  child.stdin.write('{\n')
  assert.equal((await read(null)).error.code, -32700)
  send(0, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  const init = (await read(0)).result
  assert.equal(init.protocolVersion, 1)
  assert.equal(init.agentCapabilities.loadSession, true)
  assert.deepEqual(init.agentCapabilities.sessionCapabilities.list, {})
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
  send(7, 'session/prompt', { sessionId: 'missing', prompt: [] })
  assert.equal((await read(7)).error.code, -32602)
  send(8, 'unknown')
  assert.equal((await read(8)).error.code, -32601)
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])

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
  for (const { role, content } of history) {
    const event = await read()
    assert.equal(event.method, 'session/update')
    assert.deepEqual(event.params, { sessionId, update: {
      sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
      content: { type: 'text', text: content }
    } })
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
  await turn(16, [...history, { role: 'user', content: 'continued' }])
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])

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
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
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
    process.stdout.write(String(result.allow))
  `)
  const child = spawn(process.execPath, ['--import', join(cwd, 'timer.mjs'), join(cwd, 'acp.mjs')], {
    env: { ...process.env, PRIGH_INTERACTIVE: '1', PRIGH_HOME: cwd, PRIGH_WORKSPACE: cwd },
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
  let id = 3
  for (const response of [selected('allow_once'), selected('reject_once'), selected('unknown'),
    { result: { outcome: { outcome: 'cancelled' } } }, { result: {} },
    { error: { code: -32601, message: 'unsupported' } }, null]) {
    const req = await ask(id, id === 3 ? 'large' : undefined)
    send({ id: stale.id, ...selected('allow_once') })
    if (response) send({ id: req.id, ...response })
    const allow = id === 3
    assert.deepEqual((await read()).params.update, {
      sessionUpdate: 'tool_call_update', toolCallId: req.params.toolCall.toolCallId,
      status: allow ? 'completed' : 'failed'
    })
    assert.equal((await read()).params.update.content.text, String(allow))
    assert.deepEqual(await read(), { jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    id++
  }
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
})
