import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../dist/trees.mjs', import.meta.url))
const base = mkdtempSync(join(tmpdir(), 'trees test '))
const cwd = join(base, 'repo')
const env = {
  HOME: base, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: base, PRIGH_HOME: join(base, 'app é'), PRIGH_WORKSPACE: cwd
}

function git(...args) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trimEnd()
}

function trees(args, overrides = {}, ok = true) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: base, env: { ...env, ...overrides }, encoding: 'utf8'
  })
  assert.ifError(result.error)
  assert.equal(result.status === 0, ok, JSON.stringify(args) + result.stderr)
  if (!ok) {
    assert.ok(result.stderr)
    assert.doesNotMatch(result.stderr, /file:\/\//)
  }
  return result.stdout.trimEnd()
}

try {
  mkdirSync(cwd)
  git('init', '-q', '-b', 'main')
  trees(['create', 'unborn'], {}, false)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture', '--allow-empty')
  git('branch', 'existing')
  writeFileSync(join(cwd, 'file'), 'one')
  git('add', 'file')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'second')
  writeFileSync(join(cwd, 'file'), 'dirty')
  assert.equal(trees(['list']), git('worktree', 'list'))
  const branch = 'feat/café'
  const created = trees(['create', branch], { GIT_DIR: join(base, 'missing') })
  assert.equal(dirname(created), join(env.PRIGH_HOME, 'worktrees'))
  assert.equal(git('-C', created, 'branch', '--show-current'), branch)
  assert.equal(git('rev-parse', branch), git('rev-parse', 'HEAD'))
  assert.equal(git('-C', created, 'status', '--porcelain'), '')
  assert.equal(git('status', '--porcelain'), ' M file')
  const existing = trees(['create', 'existing'], { PRIGH_HOME: '', PRIGH_WORKSPACE: created })
  assert.equal(dirname(existing), join(base, '.prigh-stag', 'worktrees'))
  assert.equal(git('-C', existing, 'branch', '--show-current'), 'existing')
  assert.equal(git('-C', existing, 'rev-parse', 'HEAD'), git('rev-parse', 'HEAD~'))
  const nested = join(existing, 'nested')
  mkdirSync(nested)
  const fromExisting = trees(['create', 'feat-café'], { PRIGH_WORKSPACE: nested })
  assert.notEqual(fromExisting, created)
  assert.equal(git('-C', fromExisting, 'rev-parse', 'HEAD'), git('rev-parse', 'existing'))
  const listing = git('worktree', 'list')
  assert.equal(trees(['list'], { PRIGH_WORKSPACE: existing }), listing)
  const refs = git('show-ref')
  for (const name of ['', '../escape', '/absolute', '-f', '--help', 'bad name', 'HEAD', '@{-1}', 'main', branch]) {
    trees(['create', name], {}, false)
  }
  trees(['remove', created], {}, false)
  trees(['create', 'extra', 'args'], {}, false)
  trees(['list'], { PRIGH_WORKSPACE: join(base, 'missing') }, false)
  symlinkSync(cwd, join(base, 'worktrees'))
  trees(['create', 'redirect'], { PRIGH_HOME: base }, false)
  assert.equal(git('worktree', 'list'), listing)
  assert.equal(git('show-ref'), refs)
} finally {
  rmSync(base, { recursive: true, force: true })
}
