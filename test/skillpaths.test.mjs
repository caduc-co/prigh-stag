import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {agentList, agentRead} from '../agent/host.mjs'

function fixture(t) {
  const far = mkdtempSync(join(tmpdir(), 'prigh-skills-'))
  const near = join(far, 'parent')
  const cwd = join(near, 'workspace')
  const home = join(far, 'home')
  mkdirSync(cwd, {recursive:true})
  mkdirSync(home)
  t.after(() => rmSync(far, {recursive:true, force:true}))
  async function run(line, env = {}) {
    const {stdout} = await promisify(execFile)('./prigh', ['-cwd', cwd, '--', line], {
      env:{PATH:process.env.PATH, HOME:home, ...env}, timeout:15000
    })
    return stdout.trim()
  }
  return {far, near, cwd, home, run}
}

function skill(base, name, label, root = '.prigh') {
  const dir = join(base, root, 'skills', name)
  mkdirSync(dir, {recursive:true})
  writeFileSync(join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${label}\ndisable-model-invocation: false\n---\nBody ${label}`)
  return dir
}

const inherit = {PRIGH_INHERIT_SKILLS:'1'}

test('only 1 enables inheritance, with workspace then nearest ancestors then HOME winning', async t => {
  const {far, near, cwd, home, run} = fixture(t)
  skill(cwd, 'local', 'workspace', '.agents')
  skill(near, 'local', 'shadowed')
  skill(near, 'shared', 'nearest', '.claude')
  skill(far, 'shared', 'shadowed')
  skill(far, 'ancestor', 'distant')
  skill(home, 'ancestor', 'shadowed')
  skill(home, 'personal', 'private')
  const local = await run('/skills')
  assert.match(local, /skill:local  workspace/)
  assert.doesNotMatch(local, /shared|ancestor|personal|shadowed/)
  assert.equal(await run('/skills', {PRIGH_INHERIT_SKILLS:'true'}), local)
  await assert.rejects(run('/skill:personal'), /Unknown skill/)
  const all = await run('/skills', inherit)
  assert.match(all, /skill:local  workspace/)
  assert.match(all, /skill:shared  nearest/)
  assert.match(all, /skill:ancestor  distant/)
  assert.match(all, /skill:personal  private/)
  assert.doesNotMatch(all, /shadowed/)

  // HOME keeps its last-place priority even when it contains the workspace.
  const nested = await run('/skills', {...inherit, HOME:near})
  assert.match(nested, /skill:shared  shadowed/)
  assert.doesNotMatch(nested, /skill:shared  nearest/)
})

test('inherited skill links are refused and general reads stay in the workspace', async t => {
  const {far, near, cwd, home, run} = fixture(t)
  const dir = skill(far, 'outside', 'secret', 'unrelated')
  symlinkSync(join(far, 'unrelated'), join(near, '.prigh'))
  const root = join(home, '.agents', 'skills')
  mkdirSync(join(root, 'file'), {recursive:true})
  symlinkSync(dir, join(root, 'directory'))
  symlinkSync(join(dir, 'SKILL.md'), join(root, 'file', 'SKILL.md'))
  const valid = skill(near, 'valid', 'accessible', '.claude')
  const all = await run('/skills', inherit)
  assert.match(all, /skill:valid/)
  assert.doesNotMatch(all, /secret|skill:outside/)
  t.mock.property(process, 'env', {...process.env, ...inherit, PRIGH_WORKSPACE:cwd})
  for (const path of [valid, '../.claude/skills/valid']) {
    assert.equal(agentRead(join(path, 'SKILL.md')).$tag, 'Error')
    assert.equal(agentList(path).$tag, 'Error')
  }
})

test('inherited skills stay hidden from ordinary prompts and expand only on explicit invocation', async t => {
  const {near, home, run} = fixture(t)
  skill(near, 'external', 'ancestor-secret')
  skill(home, 'personal', 'home-secret')
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    requests.push(JSON.parse(raw).messages)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({choices:[{message:{role:'assistant', content:'done'}}]}))
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const env = {...inherit, PRIGH_PROVIDER:'deepseek', DEEPSEEK_API_KEY:'test',
    DEEPSEEK_BASE_URL:'http://127.0.0.1:' + server.address().port}
  await run('hello', env)
  assert.doesNotMatch(JSON.stringify(requests[0]), /skill:external|skill:personal|ancestor-secret|home-secret/)
  await run('/skill:personal λ', env)
  assert.match(requests[1].at(-1).content, /Body home-secret\nλ/)
})
