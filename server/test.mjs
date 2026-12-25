import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { get } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const home = resolve(mkdtempSync('server/.test-'))
const dist = home + '/dist'
let child, base
async function start(stream) {
  child = spawn(process.execPath, [dist + '/server.mjs'], {
    env: { ...process.env, PRIGH_STREAM: stream, PORT: '0', PRIGH_HOME: home, PRIGH_WORKSPACE: home, PRIGH_FAUX: '1' },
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
    import {readFileSync,writeSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    const input = readFileSync(0, 'utf8')
    const messages = JSON.parse(input)
    if (process.cwd() !== process.env.PRIGH_HOME || input.split('\\n').length !== 2 ||
        process.env.PRIGH_STREAM !== (messages.at(-1).content === 'off' ? '0' : '1')) process.exit(1)
    const text = messages.at(-1).content
    if (process.env.PRIGH_STREAM === '1') {
      const data = Buffer.from('bad\\n{"delta":42}\\n{"delta":"draft "}\\n{"delta":"🌏\\\\n"}\\n')
      const cut = data.indexOf('🌏') + 2
      writeSync(3,data.subarray(0,cut))
      await delay(15)
      writeSync(3,data.subarray(cut))
      if (text === 'again') {
        for (let i=0;i<1100;i++) writeSync(3,' '.repeat(1024))
        writeSync(3,'\\n{"delta":"over cap"}\\n')
      }
    }
    if (text === 'fail') {
      await delay(300)
      process.exit(1)
    }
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
  async function preview() {
    for (let i=0;i<200;i++) {
      const state = await read()
      if (state.partial === 'draft 🌏\n') {
        assert.equal(state.busy,true)
        return state.messages
      }
      await new Promise(resolve => setTimeout(resolve,10))
    }
    assert.fail('Missing preview')
  }
  assert.deepEqual(await preview(),[{role:'user',content}])
  await send('second',409)
  await api('DELETE',id,undefined,409)
  const result = await pending
  assert.ok(!('partial' in result))
  assert.equal(result.busy,false)
  assert.deepEqual(result.messages,[{role:'user',content},{role:'assistant',content:'1:'+content}])
  await stop()
  assert.deepEqual(JSON.parse(readFileSync(home+'/sessions'+id+'.json','utf8')),result.messages)
  await start()
  assert.deepEqual(await read(),result)
  const failed = send('fail',502)
  await preview()
  await failed
  assert.deepEqual(await read(),result)
  const title = 'Saved 🌏'
  const renamed = {...result,title}
  assert.deepEqual(await action('rename',{title}),renamed)
  assert.deepEqual(await api('GET','',undefined,200),[{id:session.id,title}])
  const interrupted = send('cancel me',409)
  assert.deepEqual(await preview(),[...renamed.messages,{role:'user',content:'cancel me'}])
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
  await start('0')
  assert.deepEqual(await read(),updated)
  const off = await send('off')
  assert.equal(off.messages.at(-1).content,'5:off')
  assert.ok(!('partial' in off))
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
