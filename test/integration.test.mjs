import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const env = {PATH: process.env.PATH, PRIGH_FAUX: '1', PORT: '0'}

test('Sigh launcher prefers its own options and preserves the old command', () => {
  const run = command => spawnSync(command, ['hello'], {
    env: {PATH: process.env.PATH, PRIGH_FAUX:'0', SIGH_FAUX:'1'},
    input:'', encoding:'utf8', timeout:15000
  })
  for (const command of ['./sigh', './prigh']) {
    const result = run(command)
    assert.equal(result.status,0,result.stderr)
    assert.equal(result.stdout.trim(),'Faux: hello')
  }
})

test('terminal supports one-shot and interactive input', () => {
  const run = (args, input) => {
    const p = spawnSync('./prigh', args, {env, input, encoding: 'utf8', timeout: 15000})
    assert.equal(p.status, 0, p.stderr)
    return p.stdout
  }
  assert.equal(run(['hello λ'], '').trim(), 'Faux: hello λ')
  assert.match(run([], 'hello\n/new\n/quit\n'), /Faux: hello/)
})

async function webFixture(t, options = {}) {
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
      env: {...env, ...options, PRIGH_HOME: home}, stdio: ['ignore', 'pipe', 'inherit']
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
  return {api, restart: async () => { await stop(); await start() }, base: () => base}
}

test('saved chats use their own model on the next provider call after restart', {timeout: 30000}, async t => {
  const seen = []
  const mock = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const {model} = JSON.parse(raw)
    seen.push(model)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({choices:[{message:{role:'assistant', content:model}}]}))
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  t.after(() => mock.close())
  const {api, restart} = await webFixture(t, {PRIGH_FAUX:'0', OPENAI_API_KEY:'mock',
    OPENAI_BASE_URL:'http://127.0.0.1:' + mock.address().port})
  const chats = []
  for (const model of ['first-model','second-model']) {
    const {id} = await api('', 'POST', {})
    const path = '/' + id
    await api(path + '/settings', 'POST', {provider:'openai', model, mode:'chat'})
    chats.push({path,model})
  }
  await restart()
  for (const {path,model} of chats) {
    const reply = await api(path + '/messages', 'POST', {content:'hello'})
    assert.equal(reply.messages.at(-1).content, model)
  }
  assert.deepEqual(seen, ['first-model','second-model'])
})

test('web chat survives a restart and supports deletion', {timeout: 30000}, async t => {
  const {api, restart, base} = await webFixture(t)
  for (const path of ['/', '/style.css', '/web.mjs', '/stag-web/web/host.mjs']) {
    const res = await fetch(base() + path)
    assert.equal(res.status, 200)
    assert.ok((await res.text()).length > 100)
  }
  assert.deepEqual(await api(''), [])
  const unmarked = await fetch(base() + '/api/sessions', {method: 'POST', body: '{}'})
  assert.equal(unmarked.status, 403)
  const {id} = await api('', 'POST', {})
  assert.ok(id)
  const path = '/' + id
  const content = 'Hello λ 🐨'
  const session = await api(path + '/messages', 'POST', {content})
  assert.deepEqual(session.messages[0], {role: 'user', content})
  assert.deepEqual(session.messages[1], {role: 'assistant', content: 'Faux: ' + content})
  assert.equal(session.busy, false)
  await restart()
  assert.deepEqual(await api(path), session)
  const command = (...args) => {
    const p = spawnSync('./prigh', args, {
      env: {...env, PORT: new URL(base()).port}, encoding: 'utf8', timeout: 15000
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
