import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../dist/review.mjs', import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'review test '))
const env = {
  PATH: process.env.PATH,
  HOME: cwd,
  PRIGH_WORKSPACE: cwd,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: tmpdir()
}

function git(...args) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' })
}

function review(args, options = {}, ok = true) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: tmpdir(), env, encoding: 'utf8', ...options
  })
  assert.ifError(result.error)
  assert.equal(result.status === 0, ok, result.stderr)
  return ok ? result.stdout : result.stderr
}

try {
  assert.match(review([], {}, false), /Usage/)
  assert.match(review(['status', '--help'], {}, false), /Usage/)
  assert.ok(review(['status'], {}, false))
  git('init', '-q')
  const file = join(cwd, 'example')
  writeFileSync(file, 'first\n')
  git('add', 'example')
  assert.match(review(['diff']), /\+first/)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
  writeFileSync(file, 'first\nstaged\n')
  git('add', 'example')
  writeFileSync(file, 'first\nstaged\nworking\n')
  writeFileSync(join(cwd, 'extra'), '')
  const index = () => readFileSync(join(cwd, '.git/index'))
  const before = index()
  assert.equal(review(['status']), 'MM example\n?? extra\n')
  assert.match(review(['diff']), /\+staged\n\+working/)
  const agent = fileURLToPath(new URL('../dist/agent.mjs', import.meta.url))
  const ask = content => execFileSync(process.execPath, [agent], {
    env: {...env, PRIGH_FAUX: '1'}, encoding: 'utf8',
    input: JSON.stringify([{role: 'user', content}]) + '\n'
  })
  assert.match(ask('diff'), /\+staged\n\+working/)
  assert.match(ask('status'), /MM example/)
  assert.match(review(['log']), / fixture\n/)
  assert.equal(review(['status'], { cwd, env: { ...env, PRIGH_WORKSPACE: undefined } }),
    'MM example\n?? extra\n')
  assert.deepEqual(index(), before)
  console.log('review tests passed')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
