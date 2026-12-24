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
  const child = spawn(process.execPath, [join(cwd, 'acp.mjs')], {
    env: { ...process.env, PRIGH_FAUX: '1', PRIGH_WORKSPACE: '' },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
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
  assert.equal((await read(0)).result.protocolVersion, 1)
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
  await turn(6, [first, answer, { role: 'user', content: 'next' }])
  send(7, 'session/prompt', { sessionId: 'missing', prompt: [] })
  assert.equal((await read(7)).error.code, -32602)
  send(8, 'unknown')
  assert.equal((await read(8)).error.code, -32601)
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
})
