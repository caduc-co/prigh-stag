import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function fixture(t, rules) {
  const dir = mkdtempSync(join(tmpdir(), 'prigh-rules-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const file = join(dir, 'rules.json')
  const save = data => writeFileSync(file, JSON.stringify(data))
  save(rules)
  function run(command, status, mode = 'auto-edit', config = file) {
    const result = spawnSync('./prigh', ['-cwd', dir, '-faux', command], {
      env:{PATH:process.env.PATH, SHELL:'/bin/sh', PRIGH_MODE:mode, PRIGH_RULES:config},
      timeout:5000, encoding:'utf8'
    })
    const output = result.stdout + result.stderr
    assert.equal(result.status, status, output)
    return output
  }
  return {dir, file, save, run}
}

const create = path => 'write ' + JSON.stringify({path, content:'new'})

test('persisted exact and subtree rules apply to edits and creation only', t => {
  const {dir, run, save} = fixture(t, {
    deny:['café/**', 'locked'], ask:['café/nested/file'], allow:['**']
  })
  mkdirSync(join(dir, 'café/nested'), {recursive:true})
  const file = join(dir, 'café/nested/file')
  writeFileSync(file, 'before')
  assert.match(run('edit ./café//nested/./file before => after', 1), /denied by path rules/i)
  assert.equal(readFileSync(file, 'utf8'), 'before')
  assert.match(run('read café/nested/file', 0), /before/)
  run(create('café/new'), 1)
  run(create('locked'), 1)
  assert.equal(existsSync(join(dir, 'café/new')), false)
  assert.equal(existsSync(join(dir, 'locked')), false)
  run(create('locked2'), 0)
  run(create('café2'), 0)
  save({allow:['café/**']})
  run('edit café/nested/file before => after', 0)
  assert.equal(readFileSync(file, 'utf8'), 'after')
})

test('ask overrides allow in auto-edit and allow cannot elevate any mode', t => {
  const {dir, run} = fixture(t, {allow:['file', 'other'], ask:['file']})
  assert.match(run(create('file'), 1), /ask requires/i)
  for (const mode of ['ask', 'plan']) run(create('other'), 1, mode)
  // Tool-free faux chat echoes the input and makes no write attempt.
  assert.equal(run(create('other'), 0, 'chat').trim(), 'Faux: ' + create('other'))
  assert.equal(existsSync(join(dir, 'file')), false)
  assert.equal(existsSync(join(dir, 'other')), false)
  run(create('other'), 0)
  run(create('unmatched'), 0)
})

test('invalid configuration fails closed and rules cannot edit themselves', t => {
  const {dir, file, run, save} = fixture(t, {allow:['**']})
  run('edit ./rules.json allow => deny', 1)
  run(create('file'), 1, 'auto-edit', 'rules.json')
  run(create('file'), 1, 'auto-edit', join(dir, 'missing'))
  writeFileSync(file, '{')
  run(create('file'), 1)
  for (const data of [{deny:'file'}, {deny:['../file']}, {unknown:[]}]) {
    save(data)
    run(create('file'), 1)
  }
  assert.equal(existsSync(join(dir, 'file')), false)
  run(create('file'), 0, 'auto-edit', '')
})

test('rules require a regular UTF-8 file of at most 1 MiB', t => {
  const {dir, file, run} = fixture(t, {})
  const link = join(dir, 'link.json')
  symlinkSync(file, link)
  run(create('linked'), 1, 'auto-edit', link)
  const limit = 1024 * 1024
  writeFileSync(file, '{}'.padEnd(limit + 1))
  run(create('oversize'), 1)
  writeFileSync(file, '{}'.padEnd(limit))
  run(create('boundary'), 0)
  writeFileSync(file, Buffer.from('{"deny":["\xff"]}', 'latin1'))
  run(create('invalid'), 1)
})

test('canonical rules path protects a Unicode file through a directory alias', t => {
  const {dir, run} = fixture(t, {})
  mkdirSync(join(dir, 'config'))
  symlinkSync('config', join(dir, 'alias'))
  const file = join(dir, 'config', 'règles.json')
  writeFileSync(file, '{"allow":["**"]}')
  const config = join(dir, 'alias', 'règles.json')
  run(create('other'), 0, 'auto-edit', config)
  assert.match(run('edit ./config//règles.json allow => deny', 1, 'auto-edit', config),
    /denied by path rules/i)
  assert.equal(readFileSync(file, 'utf8'), '{"allow":["**"]}')
})
