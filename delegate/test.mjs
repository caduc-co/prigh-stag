// Run after building dist/agent.mjs and dist/delegate.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const delegate = fileURLToPath(new URL('../dist/delegate.mjs', import.meta.url))
const dir = fs.mkdtempSync('dist/delegate-test-')
function run(request, status = 0, program = delegate) {
  const result = spawnSync(process.execPath, [program], {
    env: { PRIGH_WORKSPACE: dir, PRIGH_FAUX: '1', PRIGH_MODE: 'auto-edit',
      PRIGH_ALLOW_EDIT: '1', PRIGH_INTERACTIVE: '1', PRIGH_STREAM: '1',
      PRIGH_ALLOW_MCP: '1', PRIGH_MCP_CONFIG: 'enabled', PRIGH_DELEGATE: '1' },
    input: (typeof request === 'string' ? request : JSON.stringify(request)) + '\n',
    encoding: 'utf8', timeout: 10000
  })
  assert.ifError(result.error)
  assert.equal(result.status, status, result.stderr + result.stdout)
  if (status) {
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.trim())
  } else assert.equal(result.stderr, '')
  return result.stdout
}

try {
  fs.writeFileSync(dir + '/file', 'old 🌏')
  assert.equal(run({task: 'read file'}), 'old 🌏\n')
  assert.deepEqual(JSON.parse(run({tasks: ['hello']})), ['Faux: hello'])
  run({tasks: ['hello', 'edit file old => new']}, 1)
  assert.equal(fs.readFileSync(dir + '/file', 'utf8'), 'old 🌏')
  for (const bad of ['{', '', {}, {task: '  '}, {task: 123}, {tasks: []},
    {tasks: ['a', null]}, {tasks: Array(7).fill('x')}, {task: 'a', tasks: ['b']}]) {
    run(bad, 2)
  }

  // A sibling fixture only replies once all six processes have started.
  fs.mkdirSync(dir + '/dist')
  fs.symlinkSync(fileURLToPath(new URL('.', import.meta.url)), dir + '/delegate')
  const copy = dir + '/dist/delegate.mjs'
  fs.copyFileSync(delegate, copy)
  fs.writeFileSync(dir + '/dist/agent.mjs', `
    import assert from 'node:assert/strict'
    import * as fs from 'node:fs'
    const env = process.env
    assert.equal(env.PRIGH_MODE, 'plan')
    for (const name of ['ALLOW_EDIT', 'ALLOW_MCP', 'INTERACTIVE', 'STREAM', 'DELEGATE'])
      assert.equal(env['PRIGH_' + name], '0')
    assert.equal(env.PRIGH_MCP_CONFIG, undefined)
    const messages = JSON.parse(fs.readFileSync(0, 'utf8'))
    assert.equal(messages.length, 1)
    assert.equal(messages[0].role, 'user')
    const dir = env.PRIGH_WORKSPACE
    fs.writeFileSync(dir + '/ready-' + process.pid, '')
    const timer = setTimeout(() => process.exit(1), 5000)
    const check = setInterval(() => {
      if (fs.readdirSync(dir).filter(n => n.startsWith('ready-')).length === 6) {
        clearTimeout(timer)
        clearInterval(check)
        console.log(messages[0].content)
      }
    }, 10)
  `)
  const tasks = ['first\nline', '🌏', 'a', 'b', 'c', 'd']
  assert.deepEqual(JSON.parse(run({tasks}, 0, copy)), tasks)
  console.log('delegate tests passed')
} finally {
  fs.rmSync(dir, {recursive: true, force: true})
}
