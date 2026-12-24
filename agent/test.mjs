// Run with node agent/test.mjs after compiling dist/agent.mjs.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import * as fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const dir = fs.mkdtempSync('dist/agent-test-')
const agent = fileURLToPath(new URL('../dist/agent.mjs', import.meta.url))
async function run(prompt, env = {}, error = false) {
  const child = spawn(process.execPath, [agent], {
    env: { PRIGH_FAUX:'1', PRIGH_WORKSPACE:dir, ...env }, timeout: 6000
  })
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', s => out += s)
  child.stderr.setEncoding('utf8').on('data', s => err += s)
  child.stdin.write(JSON.stringify([
    {role:'system', content:'instructions'},
    {role:'user', content:'earlier'},
    {role:'assistant', content:'ok'},
    {role:'user', content:prompt}
  ]) + '\n')
  const [code] = await once(child, 'close')
  assert.equal(code, error ? 1 : 0, prompt + ' ' + err + out)
  if (error) assert.equal(out, '')
  return (error ? err : out).trimEnd()
}

let count = 0
let repeat = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const {messages, tools, model, system} = JSON.parse(body)
  assert.equal(model, 'test')
  assert.equal(tools.length, 3)
  const anthropic = req.url === '/v1/messages'
  if (anthropic) {
    assert.equal(system, 'instructions')
    assert.equal(req.headers['x-api-key'], 'key')
  } else {
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer key')
  }
  if (count++) {
    const last = messages.at(-1)
    assert.equal(anthropic ? last.content[0].content : last.content, 'new 🌏')
  }
  const call = count === 1 || repeat
  const input = {path:'file'}
  const content = call ? [{type:'tool_use', id:'id', name:'read', input}] : [{type:'text', text:'done'}]
  const message = call ? {role:'assistant', content:null, tool_calls:[
    {id:'id', type:'function', function:{name:'read', arguments:JSON.stringify(input)}}
  ]} : {role:'assistant', content:'done'}
  res.end(JSON.stringify(anthropic ? {content} : {choices:[{message}]}))
})

try {
  fs.writeFileSync(dir + '/file', 'old 🌏')
  fs.chmodSync(dir + '/file', 0o750)
  fs.mkdirSync(dir + '/.git')
  fs.writeFileSync(dir + '/.git/config', 'metadata')
  fs.writeFileSync(dir + '/multiple', 'aaa')
  fs.symlinkSync('..', dir + '/escape')
  assert.equal(await run('Hello 🌏'), 'Faux: Hello 🌏')
  assert.match(await run('list'), /file/)
  assert.equal(await run('search old'), 'file:1:old 🌏')
  assert.equal(await run('read file'), 'old 🌏')
  assert.equal(await run('read file', {PRIGH_MODE:'chat'}), 'Faux: read file')
  await run('edit file old new', {PRIGH_MODE:'plan', PRIGH_ALLOW_EDIT:'1'}, true)
  const edit = {PRIGH_ALLOW_EDIT:'1'}
  for (const cmd of ['read .git/config', 'read ../agent.mjs', 'read /etc/passwd', 'read escape/agent.mjs', 'edit multiple aa b'])
    await run(cmd, edit, true)
  await run('edit file old new', {}, true)
  await run('edit file old => new', edit)
  assert.equal(fs.readFileSync(dir + '/file', 'utf8'), 'new 🌏')
  assert.equal(fs.statSync(dir + '/file').mode & 0o777, 0o750)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const env = {PRIGH_FAUX:'0', PRIGH_MODEL:'test', OPENAI_API_KEY:'key', OPENAI_BASE_URL:base,
    ANTHROPIC_API_KEY:'key', ANTHROPIC_BASE_URL:base + '/v1/'}
  for (const provider of ['openai', 'anthropic']) {
    count = 0
    assert.equal(await run('hello', {...env, PRIGH_PROVIDER:provider}), 'done')
    assert.equal(count, 2)
  }
  count = 0
  repeat = true
  assert.match(await run('loop', env, true), /limit/)
  assert.equal(count, 13)
  console.log('Agent tests passed')
} finally {
  server.close()
  fs.rmSync(dir, {recursive:true})
}
