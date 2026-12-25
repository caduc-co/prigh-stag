import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../dist/memory.mjs', import.meta.url))
const home = fs.mkdtempSync(join(tmpdir(), 'prigh-memory-'))
const env = { ...process.env, HOME: home, PRIGH_HOME: join(home, 'custom') }
const dir = join(env.PRIGH_HOME, 'memory')
const file = join(dir, 'notes.json')
function run(status, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' })
  assert.equal(result.status, status, result.stderr || args[0])
  if (status) assert.equal(result.stdout, '')
  return result.stdout
}
const ok = (...args) => run(0, ...args)
try {
  assert.equal(ok('context'), '')
  assert.equal(ok('list'), '')
  assert.ok(!fs.existsSync(dir))
  run(2, 'set', 'missing')
  const name = '../my café'
  ok('set', name, '🌏\nsecond')
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(ok('context'), '')
  assert.equal(ok('list'), name + '\n')
  assert.equal(ok('get', name), '🌏\nsecond\n')
  ok('on')
  assert.equal(ok('context'), name + ': 🌏\nsecond\n')
  ok('set', name, 'replacement')
  assert.equal(ok('context'), name + ': replacement\n')
  ok('off')
  assert.equal(ok('context'), '')
  assert.equal(ok('get', name), 'replacement\n')
  ok('forget', name)
  run(1, 'get', name)
  run(1, 'forget', name)
  assert.equal(ok('list'), '')
  for (const bad of [' ', 'a\nb', 'é'.repeat(65)]) run(1, 'set', bad, 'a')
  run(1, 'set', 'a', ' ')
  run(1, 'set', 'a', '🌏'.repeat(1025))
  for (const key of ['a', 'b', 'c']) ok('set', key, 'x'.repeat(4096))
  ok('set', 'd', 'y'.repeat(4080))
  ok('on')
  assert.equal(ok('context').length, 16384)
  run(1, 'set', 'd', 'y'.repeat(4081))
  assert.equal(ok('context').length, 16384)
  fs.writeFileSync(file + '.tmp', 'pending')
  run(1, 'off')
  assert.equal(ok('context').length, 16384)
  assert.equal(fs.readFileSync(file + '.tmp', 'utf8'), 'pending')
  fs.unlinkSync(file + '.tmp')
  const entries = Array.from({ length: 64 }, (_, i) => [String(i), 'note'])
  fs.writeFileSync(file, JSON.stringify([false, Object.fromEntries(entries)]))
  run(1, 'set', '65', 'extra')
  ok('set', '0', 'updated')
  fs.writeFileSync(file, ' '.repeat(65537))
  run(1, 'on')
  fs.writeFileSync(file, '{')
  run(1, 'context')
  run(1, 'set', 'new', 'data')
  assert.equal(fs.readFileSync(file, 'utf8'), '{')
  delete env.PRIGH_HOME
  ok('set', 'fallback', 'works')
  assert.ok(fs.existsSync(join(home, '.prigh-stag', 'memory', 'notes.json')))
  console.log('memory tests passed')
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
