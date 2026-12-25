import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { get } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const home = resolve(mkdtempSync('server/.test-'))
const dist = home + '/dist'
let child, base
async function start() {
  child = spawn(process.execPath, [dist + '/server.mjs'], {
    env: { ...process.env, PORT: '0', PRIGH_HOME: home, PRIGH_WORKSPACE: home, PRIGH_FAUX: '1' },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const [line] = await once(child.stdout, 'data', {signal: AbortSignal.timeout(5000)})
  base = line.toString().trim().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+)$/)[1]
}
async function stop() {
  if (child && child.kill()) await once(child, 'exit')
}
const path = '/api/sessions'
async function api(method, suffix, body, status, headers = {'X-Prigh':'1'}) {
  const res = await fetch(base + path + suffix, {method, headers, body: JSON.stringify(body)})
  const data = await res.json()
  assert.equal(res.status, status, JSON.stringify(data))
  if (status >= 400) assert.equal(typeof data.error, 'string')
  return data
}

try {
  mkdirSync(dist)
  mkdirSync(home + '/server')
  copyFileSync('dist/server.mjs', dist + '/server.mjs')
  copyFileSync('server/host.mjs', home + '/server/host.mjs')
  for (const name of ['index.html','style.css','web.mjs']) writeFileSync(dist + '/' + name, name)
  writeFileSync(dist + '/agent.mjs', `
    import {readFileSync} from 'node:fs'
    const input = readFileSync(0, 'utf8')
    const messages = JSON.parse(input)
    if (process.cwd() !== process.env.PRIGH_HOME || input.split('\\n').length !== 2 ||
        messages.at(-1).content === 'fail') process.exit(1)
    setTimeout(() => process.stdout.write(messages.length + ':' + messages.at(-1).content + (messages.length === 1 ? '\\r\\n' : '\\n')), messages.at(-1).content === 'cancel me' ? 5000 : 300)
  `)
  await start()
  for (const name of ['', 'index.html','style.css','web.mjs'])
    assert.equal(await (await fetch(base + '/' + name)).text(), name || 'index.html')
  const [invalid] = await once(get(base + path, {headers:{Host:'example.org'}}), 'response')
  assert.equal(invalid.statusCode, 403)
  invalid.resume()
  await api('GET','',undefined,403,{Origin:'http://example.org'})
  await api('POST','',{},403,{})
  await api('POST','',[],400)
  const session = await api('POST','',{},201,{'X-Prigh':'1',Origin:base})
  const id = '/' + session.id
  assert.deepEqual(await api('GET','',undefined,200),[session])
  const send = (content, status=200) => api('POST',id+'/messages',{content},status)
  const action = (name, body={}, status=200) => api('POST',id+'/'+name,body,status)
  for (const name of ['rename','fork','stop']) {
    await api('POST',id+'/'+name,{},403,{})
    await action(name,{extra:true},400)
    await api('POST','/missing/'+name,{},404)
  }
  await action('rename',{title:1},400)
  await action('rename',{title:'   '},400)
  await action('stop',{},409)
  await send(1,400)
  const content = 'Hello 🌏\nworld\n'
  const pending = send(content)
  const read = () => api('GET',id,undefined,200)
  for (let i=0; !(await read()).busy; i++) assert.ok(i < 100)
  await send('second',409)
  await api('DELETE',id,undefined,409)
  const result = await pending
  assert.equal(result.busy,false)
  assert.deepEqual(result.messages,[{role:'user',content},{role:'assistant',content:'1:'+content}])
  await stop()
  assert.deepEqual(JSON.parse(readFileSync(home+'/sessions'+id+'.json','utf8')),result.messages)
  await start()
  assert.deepEqual(await read(),result)
  await send('fail',502)
  assert.deepEqual(await read(),result)
  const title = 'Saved 🌏'
  const renamed = {...result,title}
  assert.deepEqual(await action('rename',{title}),renamed)
  assert.deepEqual(await api('GET','',undefined,200),[{id:session.id,title}])
  const interrupted = send('cancel me',409)
  for (let i=0; !(await read()).busy; i++) assert.ok(i < 100)
  await action('rename',{title:'busy'},409)
  await action('fork',{},409)
  await action('stop',{extra:true},400)
  assert.deepEqual(await action('stop'),renamed)
  await interrupted
  await action('stop',{},409)
  const copy = await action('fork')
  assert.notEqual(copy.id,session.id)
  assert.deepEqual(copy,{...renamed,id:copy.id})
  const updated = await send('again')
  assert.equal(updated.title,title)
  assert.equal(updated.messages.at(-1).content,'3:again')
  await stop()
  await start()
  assert.deepEqual(await read(),updated)
  const readCopy = () => api('GET','/'+copy.id,undefined,200)
  assert.deepEqual(await readCopy(),copy)
  await api('DELETE',id,undefined,403,{})
  await api('DELETE',id,undefined,200)
  await api('GET',id,undefined,404)
  assert.deepEqual(await readCopy(),copy)
  console.log('Server checks passed')
} finally {
  await stop()
  rmSync(home,{recursive:true})
}
