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
    env: { PRIGH_FAUX:'1', PRIGH_WORKSPACE:dir, ...env }, detached:true, timeout: 6000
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

// util-linux script supplies a controlling tty independently of all three streams.
function terminal(env) {
  return spawn('script', ['-qefc',
    'exec "$NODE" "$AGENT" < "$D/input" > "$D/out" 2> "$D/err"', '/dev/null'], {
    env: {PRIGH_FAUX:'1', ...env, PRIGH_WORKSPACE:dir, D:dir,
      NODE:process.execPath, AGENT:agent, SHELL:'/bin/sh'}, timeout:6000
  })
}

async function askTests() {
  const ask = {PRIGH_MODE:'ask', PRIGH_ALLOW_EDIT:'1'}
  assert.match(await run('edit file old new', ask, true), /PRIGH_INTERACTIVE/)
  ask.PRIGH_INTERACTIVE = '1'
  assert.match(await run('edit file old new', ask, true), /tty/)
  assert.equal(await run('read file', ask), 'old 🌏')

  const path = 'test\x1b[2J'
  const old = 'old\ntext'
  const fresh = 'new\r\x1b[31m\u202e'
  const initial = 'left\t' + old + ' right'
  const file = dir + '/' + path
  const content = 'edit ' + JSON.stringify({path, old, new:fresh})
  fs.writeFileSync(dir + '/input', JSON.stringify([{role:'user', content}]) + '\nyes\n')
  for (const reply of ['\n', 'no\n', 'y extra\n', '\x04', 'yes\n', 'y\n']) {
    fs.writeFileSync(file, initial)
    const changed = reply === 'yes\n'
    const child = terminal(ask)
    let tty = '', sent = false
    child.stdout.setEncoding('utf8').on('data', s => {
      tty += s
      if (!sent && tty.includes('[y/N] ')) {
        sent = true
        if (changed) fs.writeFileSync(file, 'concurrent')
        child.stdin.write(reply)
      }
    })
    const [code] = await once(child, 'close')
    assert.ok(sent, tty)
    assert.doesNotMatch(tty, /[\x1b\u202e]/)
    assert.ok(tty.includes('test\\u001b[2J" at byte offset 5'), tty)
    assert.ok(tty.includes('Before: "left\\t"'))
    assert.ok(tty.includes('Remove: "old\\ntext"'))
    assert.ok(tty.includes('Insert: "new\\r\\u001b[31m\\xe2\\x80\\xae"'))
    assert.ok(tty.includes('After:  " right"'))
    const accepted = reply === 'y\n'
    assert.equal(code, accepted ? 0 : 1, tty)
    assert.equal(fs.readFileSync(file, 'utf8'),
      changed ? 'concurrent' : accepted ? initial.replace(old, fresh) : initial)
    if (!accepted) assert.match(fs.readFileSync(dir + '/err', 'utf8'),
      changed ? /File changed/ : /Edit denied/)
  }
}

let batch = false
async function batchTest(env) {
  batch = true
  fs.writeFileSync(dir + '/input', JSON.stringify([{role:'user', content:'edit twice'}]) + '\n')
  const child = terminal({...env, PRIGH_MODE:'ask', PRIGH_INTERACTIVE:'1'})
  let prompts = 0, pending = ''
  child.stdout.setEncoding('utf8').on('data', s => {
    pending += s
    if (pending.includes('[y/N] ')) {
      pending = ''
      child.stdin.write(prompts++ === 0 ? 'y\n' : 'n\n')
    }
  })
  const [code] = await once(child, 'close')
  assert.equal(code, 0, fs.readFileSync(dir + '/err', 'utf8'))
  assert.equal(prompts, 2)
  assert.equal(fs.readFileSync(dir + '/file', 'utf8'), 'first 🌏')
  batch = false
}

let count = 0
let repeat = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const {messages, tools, model, system} = JSON.parse(body)
  assert.equal(model, 'test')
  if (batch) {
    assert.ok(tools.some(t => t.function.name === 'edit'))
    const call = (id, old, next) => ({id, type:'function', function:{
      name:'edit', arguments:JSON.stringify({path:'file', old, new:next})}})
    const message = {role:'assistant', content:'done'}
    if (messages.at(-1).role === 'user')
      message.tool_calls = [call('a', 'new', 'first'), call('b', 'first', 'second')]
    else assert.match(messages.at(-1).content, /Edit denied/)
    return res.end(JSON.stringify({choices:[{message}]}))
  }
  assert.equal(tools.length, 5)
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
  const create = path => 'write ' + JSON.stringify({path,content:'created λ'})
  await run(create('fresh'), {}, true)
  await run(create('fresh'), edit)
  assert.equal(fs.readFileSync(dir + '/fresh','utf8'), 'created λ')
  const patch = changes => 'patch ' + JSON.stringify({path:'fresh',changes:JSON.stringify(changes)})
  const first = {old:'created',new:'made'}
  await run(patch([first]), {}, true)
  await run(patch([first,{old:'create',new:'conflict'}]), edit, true)
  await run(patch([first,{old:'missing',new:''}]), edit, true)
  assert.equal(fs.readFileSync(dir + '/fresh','utf8'), 'created λ')
  await run(patch([{old:'λ',new:'π'},first]), edit)
  assert.equal(fs.readFileSync(dir + '/fresh','utf8'), 'made π')
  for (const name of ['file','../escape','.git/HEAD','escape/new','fresh'])
    await run(create(name), edit, true)
  assert.equal(fs.readFileSync(dir + '/file','utf8'), 'old 🌏')
  for (const cmd of ['read .git/config', 'read ../agent.mjs', 'read /etc/passwd', 'read escape/agent.mjs', 'edit multiple aa b'])
    await run(cmd, edit, true)
  await run('edit file old new', {}, true)
  await askTests()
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
  await batchTest({...env, PRIGH_PROVIDER:'openai'})
  console.log('Agent tests passed')
} finally {
  server.close()
  fs.rmSync(dir, {recursive:true})
}
