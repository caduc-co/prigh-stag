import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const env = {PATH: process.env.PATH, PRIGH_FAUX: '1', PORT: '0'}

test('terminal supports one-shot and interactive input', () => {
  const run = (args, input) => {
    const p = spawnSync('./prigh', args, {env, input, encoding: 'utf8', timeout: 15000})
    assert.equal(p.status, 0, p.stderr)
    return p.stdout
  }
  assert.equal(run(['hello λ'], '').trim(), 'Faux: hello λ')
  assert.match(run([], 'hello\n/new\n/quit\n'), /Faux: hello/)
})

test('web chat survives a restart and supports deletion', {timeout: 30000}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'prigh-test-'))
  let server, base
  async function stop() {
    if (server?.exitCode === null && !server.signalCode) {
      const exited = once(server, 'exit')
      server.kill()
      await exited
    }
  }
  t.after(async () => {
    await stop()
    rmSync(home, {recursive: true, force: true})
  })
  async function start() {
    server = spawn('./prigh', ['-web'], {
      env: {...env, PRIGH_HOME: home}, stdio: ['ignore', 'pipe', 'inherit']
    })
    const [line] = await once(server.stdout, 'data', {signal: AbortSignal.timeout(5000)})
    base = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
  }
  const api = async (path, method = 'GET', data) => {
    const res = await fetch(base + '/api/sessions' + path, {
      method, headers: {'X-Prigh': '1', 'Content-Type': 'application/json'},
      body: JSON.stringify(data)
    })
    if (res.status === 204) return
    const result = await res.json()
    assert.ok(res.ok, JSON.stringify(result))
    return result
  }
  await start()
  for (const path of ['/', '/style.css', '/web.mjs']) {
    const res = await fetch(base + path)
    assert.equal(res.status, 200)
    assert.ok((await res.text()).length > 100)
  }
  assert.deepEqual(await api(''), [])
  const unmarked = await fetch(base + '/api/sessions', {method: 'POST', body: '{}'})
  assert.equal(unmarked.status, 403)
  const {id} = await api('', 'POST', {})
  assert.ok(id)
  const path = '/' + id
  const content = 'Hello λ 🐨'
  const session = await api(path + '/messages', 'POST', {content})
  assert.deepEqual(session.messages[0], {role: 'user', content})
  assert.deepEqual(session.messages[1], {role: 'assistant', content: 'Faux: ' + content})
  assert.equal(session.busy, false)
  await stop()
  await start()
  assert.deepEqual(await api(path), session)
  const command = (...args) => {
    const p = spawnSync('./prigh', args, {
      env: {...env, PORT: new URL(base).port}, encoding: 'utf8', timeout: 15000
    })
    assert.equal(p.status, 0, p.stderr)
    return p.stdout
  }
  assert.ok(command('--sessions').includes(id))
  assert.ok(command('--session', id, 'follow up').includes('Faux: follow up'))
  assert.equal((await api(path)).messages.length, 4)
  command('--session', id, '/rename', 'Test λ')
  assert.equal((await api(path)).title, 'Test λ')
  command('--session', id, '/fork')
  const fork = (await api('')).find(s => s.id !== id)
  assert.ok(fork)
  assert.deepEqual((await api('/' + fork.id)).messages, (await api(path)).messages)
  command('--session', fork.id, 'branch only')
  assert.equal((await api(path)).messages.length, 4)
  assert.equal((await api('/' + fork.id)).messages.length, 6)
  assert.match(command('export', fork.id, 'markdown'), /branch only/)
  assert.equal(JSON.parse(command('export', fork.id, 'json')).messages.length, 6)
  await api('/' + fork.id, 'DELETE')
  await api(path, 'DELETE')
  assert.deepEqual(await api(''), [])
})
