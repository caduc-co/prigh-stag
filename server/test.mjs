import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { get } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const home = resolve(mkdtempSync('server/.test-'))
const dist = home + '/dist'
let child, base
const probe = createServer()
async function start(stream, mode='plan', fastExpiry=false) {
  const args = [dist + '/server.mjs']
  if (fastExpiry) {
    // Accelerate only the five-minute timer in this server process.
    const clock = `
      const schedule = globalThis.setTimeout
      globalThis.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 300000 ? 50 : ms, ...args)
    `
    args.unshift('--import', 'data:text/javascript,' + encodeURIComponent(clock))
  }
  child = spawn(process.execPath, args, {
    env: { ...process.env, PRIGH_INTERACTIVE: '1', PRIGH_MODE: mode, PRIGH_PROVIDER: 'anthropic', PRIGH_MODEL: 'default',
      PRIGH_MEMORY: '1', TEST_PORT: probe.address()?.port, PRIGH_STREAM: stream, PORT: '0', PRIGH_HOME: home, PRIGH_WORKSPACE: home, PRIGH_FAUX: '1' },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const [line] = await once(child.stdout, 'data', {signal: AbortSignal.timeout(5000)})
  base = line.toString().trim().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+)$/)[1]
}
async function stop() {
  if (child && child.kill()) await once(child, 'exit')
}
const path = '/api/sessions'
const api = (method, suffix, ...args) => request(method, path + suffix, ...args)
async function request(method, route, body, status, headers = {'X-Prigh':'1'}) {
  const res = await fetch(base + route, {method, headers, body: JSON.stringify(body)})
  const data = await res.json()
  assert.equal(res.status, status, JSON.stringify(data))
  if (status >= 400) assert.equal(typeof data.error, 'string')
  return data
}

try {
  mkdirSync(dist)
  mkdirSync(home + '/server')
  mkdirSync(home + '/wire')
  copyFileSync('wire/host.mjs', home + '/wire/host.mjs')
  copyFileSync('dist/server.mjs', dist + '/server.mjs')
  copyFileSync('server/host.mjs', home + '/server/host.mjs')
  for (const name of ['index.html','style.css','web.mjs']) writeFileSync(dist + '/' + name, name)
  writeFileSync(dist + '/agent.mjs', `
    import {spawn} from 'node:child_process'
    import {randomUUID} from 'node:crypto'
    import {readFileSync,readSync,writeSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    const input = readFileSync(0, 'utf8')
    const messages = JSON.parse(input)
    if (process.cwd() !== process.env.PRIGH_HOME || input.split('\\n').length !== 2 ||
        process.env.PRIGH_STREAM !== (messages.at(-1).content === 'off' ? '0' : '1')) process.exit(1)
    const text = messages.at(-1).content
    if (text === 'pictures') {
      console.log(JSON.stringify(messages.at(-1).images))
      process.exit(0)
    }
    if (text === 'env') {
      const {PRIGH_PROVIDER, PRIGH_MODEL, PRIGH_MODE, PRIGH_MEMORY} = process.env
      console.log([PRIGH_PROVIDER, PRIGH_MODEL, PRIGH_MODE, PRIGH_MEMORY].join(','))
      process.exit(0)
    }
    if (text === 'tree') {
      spawn(process.execPath, ['-e', "require('net').connect(+process.env.TEST_PORT,'127.0.0.1');setTimeout(()=>process.exit(),10000)"])
      await delay(10000)
    }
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
    if (process.env.PRIGH_APPROVAL_FD !== '4' || 'PRIGH_INTERACTIVE' in process.env) process.exit(1)
    async function ask() {
      const id = randomUUID()
      const preview = 'example 🌏\\n-before\\n+after'
      const data = Buffer.from(JSON.stringify({id,preview})+'\\n')
      const cut = data.indexOf('🌏') + 2
      writeSync(4,data.subarray(0,cut))
      await delay(15)
      writeSync(4,data.subarray(cut))
      const byte = Buffer.alloc(1)
      let line = ''
      do {
        if (readSync(4,byte) !== 1) process.exit(1)
        line += byte
      } while (!line.endsWith('\\n'))
      const reply = JSON.parse(line)
      if (reply.id !== id || typeof reply.allow !== 'boolean') process.exit(1)
      return reply.allow
    }
    if (text === 'retry' && await ask()) process.exit(1)
    if (text === 'edit example before => after' || text === 'retry') {
      console.log(await ask() ? 'allowed' : 'denied')
      process.exit(0)
    }
    if (text === 'broken') {
      writeSync(4,'{"id":"bad","preview":"bad"}\\n')
      await delay(5000)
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
  for (const name of ['rename','fork','stop','settings','pin','approval']) {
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
  const cfg = {provider:'responses',model:'gpt-4.1-mini',mode:'plan'}
  await action('pin',{index:0,pinned:true},409)
  await action('settings',cfg,409)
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
  for (const body of [{temporary:false},{temporary:true,key:'secret'}])
    await api('POST','',body,400)
  const settings = (sid,body,status=200) => api('POST',sid+'/settings',body,status)
  const saved = '/'+copy.id
  for (const patch of [{provider:'unknown'},{mode:'auto-edit'},{mode:'ask'},{model:1},
                       {temporary:true},{apiKey:'secret'},{model:'sk-secret'},{model:'a\\nb'}])
    await settings(saved,{...cfg,...patch},400)
  const configured = await settings(saved,cfg)
  assert.deepEqual(configured.settings,{...cfg,temporary:false})
  assert.deepEqual(await api('GET','',undefined,200),[{id:copy.id,title}])
  await stop()
  probe.listen(0,'127.0.0.1')
  await once(probe,'listening')
  await start(undefined,'chat')
  await request('POST','/api/files',{path:'.'},403)
  assert.deepEqual(await readCopy(),configured)
  const environment = async sid => (await api('POST',sid+'/messages',{content:'env'},200)).messages.at(-1).content
  assert.equal(await environment(saved),'responses,gpt-4.1-mini,chat,1')
  const empty = {provider:'',model:'',mode:''}
  assert.ok(!('settings' in await settings(saved,empty)))
  assert.equal(await environment(saved),'anthropic,default,chat,1')

  const temp = await api('POST','',{temporary:true},201)
  assert.ok(!('settings' in temp))
  const sid = '/'+temp.id
  assert.deepEqual((await api('GET',sid,undefined,200)).settings,{...empty,temporary:true})
  const opts = {provider:'deepseek',model:'deepseek-chat',mode:'chat'}
  await settings(sid,opts)
  await api('POST',sid+'/rename',{title:'private'},200)
  const fork = await api('POST',sid+'/fork',{},200)
  assert.deepEqual(fork.settings,{...opts,temporary:true})
  assert.equal(await environment('/'+fork.id),'deepseek,deepseek-chat,chat,0')
  const temporaryPinned = await api('POST','/'+fork.id+'/pin',{index:0,pinned:true},200)
  assert.deepEqual(temporaryPinned.pins,[0])
  for (const session of [temp,fork])
    assert.equal(existsSync(home+'/sessions/'+session.id+'.json'),false)
  await api('DELETE',sid,undefined,200)

  if (process.platform !== 'win32') {
    for (const shutdown of [false,true]) {
      const signal = AbortSignal.timeout(3000)
      const connection = once(probe,'connection',{signal})
      const pendingTree = api('POST',saved+'/messages',{content:'tree'},409)
        .catch(error => { if (!shutdown || error.name !== 'TypeError') throw error })
      const [socket] = await connection
      const closed = once(socket,'close',{signal})
      if (shutdown) await stop()
      else await api('POST',saved+'/stop',{},200)
      await Promise.all([closed,pendingTree])
    }
  } else await stop()
  await start()
  await api('GET','/'+fork.id,undefined,404)
  const search = (query,status=200,headers) => request('POST','/api/search',{query},status,headers)
  await search('hello',403,{})
  for (const query of [null,42,'   ']) await search(query,400)
  assert.deepEqual(await search('absent'),[])
  assert.deepEqual(await search(' saved '),[{id:copy.id,title,index:-1,snippet:title}])
  assert.deepEqual(await search('WORLD'),[{id:copy.id,title,index:0,snippet:content}])
  assert.deepEqual(await search('1:hello'),[{id:copy.id,title,index:1,snippet:'1:'+content}])

  const pin = (index,pinned,status=200) => api('POST',saved+'/pin',{pinned,index},status)
  for (const index of [-1,6,1.5,'1',null]) await pin(index,true,400)
  await pin(0,1,400)
  const before = await readCopy()
  assert.deepEqual(await pin(1,true),{...before,pins:[1]})
  await pin(0,true)
  assert.deepEqual((await pin(1,true)).pins,[0,1])
  const pinnedCopy = await api('POST',saved+'/fork',{},200)
  assert.deepEqual(pinnedCopy.pins,[0,1])
  assert.deepEqual((await pin(0,false)).pins,[1])
  const long = '🌏'.repeat(60)+'xNeedle'+'🌏'.repeat(60)
  const extended = await api('POST',saved+'/messages',{content:long},200)
  assert.deepEqual(extended.pins,[1])
  await stop()
  await start()
  assert.deepEqual(await readCopy(),extended)
  assert.deepEqual(await api('GET','/'+pinnedCopy.id,undefined,200),pinnedCopy)
  assert.ok(!('pins' in await pin(1,false)))
  assert.deepEqual((await search('hello')).map(hit => hit.id).sort(),[copy.id,pinnedCopy.id].sort())
  const hits = await search('needle')
  assert.equal(hits.length,1)
  assert.equal(hits[0].index,6)
  assert.match(hits[0].snippet,/Needle/)
  assert.ok(hits[0].snippet.length < long.length && !hits[0].snippet.includes('�'))
  await stop()
  await start(undefined,'ask')
  assert.equal(await environment(saved),'anthropic,default,ask,1')
  const decide = (id,allow,status=200) => api('POST',saved+'/approval',{allow,id},status)
  async function pendingApproval() {
    for (let i=0;i<200;i++) {
      const state = await readCopy()
      if (state.approval) return state
      await new Promise(resolve => setTimeout(resolve,10))
    }
    assert.fail('Missing approval')
  }
  let previous = session.id
  for (const allow of [false,null,true]) {
    const turn = api('POST',saved+'/messages',{content:'edit example before => after'},allow === null ? 409 : 200)
    const state = await pendingApproval()
    assert.equal(state.busy,true)
    assert.equal(state.partial,'draft 🌏\n')
    const {id,preview} = state.approval
    assert.equal(preview,'example 🌏\n-before\n+after')
    await decide(previous,true,409)
    await decide(id,'true',400)
    await api('POST',saved+'/approval',{id,allow:true},403,{})
    assert.deepEqual((await readCopy()).approval,state.approval)
    if (allow === null) await api('POST',saved+'/stop',{},200)
    else assert.deepEqual(await decide(id,allow),{})
    await decide(id,true,409)
    const result = await turn
    if (allow !== null) assert.equal(result.messages.at(-1).content,allow ? 'allowed' : 'denied')
    assert.ok(!('approval' in await readCopy()))
    previous = id
  }
  const retry = api('POST',saved+'/messages',{content:'retry'},200)
  await decide((await pendingApproval()).approval.id,false)
  await decide((await pendingApproval()).approval.id,true)
  assert.equal((await retry).messages.at(-1).content,'allowed')
  await api('POST',saved+'/messages',{content:'broken'},502)
  await stop()
  await start(undefined,'auto-edit',true)
  // Emulate a path rule requesting approval outside ask mode.
  const expired = await Promise.race([
    api('POST',saved+'/messages',{content:'edit example before => after'},200),
    new Promise((_,reject) => setTimeout(() => reject(Error('No timeout denial')),3000).unref())
  ])
  assert.equal(expired.messages.at(-1).content,'denied')
  assert.ok(!('approval' in await readCopy()))
  const files = (path, status=200) => request('POST','/api/files',{path},status)
  const folder = home + '/docs'
  mkdirSync(folder)
  mkdirSync(folder + '/.git')
  mkdirSync(folder + '/sub')
  writeFileSync(folder + '/🌏', 'héllo')
  symlinkSync(folder + '/🌏',folder + '/alias')
  symlinkSync(folder,home + '/linked')
  await request('POST','/api/files',{path:'.'},403,{})
  await request('POST','/api/files',{path:1},400)
  assert.ok((await files('.')).entries.some(e => e.name === 'docs' && e.directory))
  assert.deepEqual((await files('docs')).entries.sort((a,b) => a.name < b.name ? -1 : 1),
    [{name:'sub',directory:true},{name:'🌏',directory:false}])
  assert.deepEqual(await files('docs/🌏'),{path:'docs/🌏',content:'héllo'})
  for (const name of ['',folder,'..','docs/../docs','docs/.git','linked/🌏','docs/alias'])
    await files(name,400)
  linkSync(folder + '/🌏',folder + '/hard')
  await files('docs/hard',400)
  await files('docs/🌏',400)
  writeFileSync(folder + '/limit','a'.repeat(131072))
  assert.equal((await files('docs/limit')).content.length,131072)
  for (const data of [Buffer.from([255]),'a\0b','a'.repeat(131073)]) {
    writeFileSync(folder + '/limit',data)
    await files('docs/limit',400)
  }

  const photo = '/' + (await api('POST','',{},201)).id
  const post = (images,content='pictures',status=400) =>
    api('POST',photo+'/messages',{images,content},status)
  const png = 'data:image/png;base64,'
  const small = png + 'iVBORw0KGgo='
  const images = [small,'data:image/jpeg;base64,/9j/',small]
  for (const bad of [null,small,[1],['https://example.org'],['data:image/gif;base64,YQ=='],
                     [png],[png+'!'],[png+'/9j/'],[small+'!'],[png+'iVBORw0KGgp='],[small.replace('png','jpeg')],[...images,small]]) await post(bad)
  await post(images,'  ')
  await api('POST',photo+'/messages',{images},400)
  await api('POST',photo+'/messages',{content:'ok',images,extra:true},400)
  const large = png + 'iVBORw0KGgoA' + 'A'.repeat(4*1024*1024-12)
  await post([large,small])
  await post([large+'AA=='])
  assert.equal((await post([large],'limit',200)).messages[0].images[0].length,large.length)
  const resultPhotos = await post(images,'pictures',200)
  assert.deepEqual(JSON.parse(resultPhotos.messages.at(-1).content),images)
  await stop()
  await start()
  assert.deepEqual((await api('GET',photo,undefined,200)).messages.at(-2),
    {role:'user',content:'pictures',images})
  await stop()

  // Use the built agent with its real approval channel and filesystem bindings.
  rmSync(dist + '/agent.mjs')
  symlinkSync(resolve('dist/agent.mjs'), dist + '/agent.mjs')
  await start(undefined,'ask')
  const example = home + '/example'
  writeFileSync(example,'before')
  const original = await readCopy()
  const edit = status => api('POST',saved+'/messages',{content:'edit example before => after'},status)
  for (const allow of [false,true]) {
    const turn = edit(allow ? 200 : 403)
    const {approval} = await pendingApproval()
    assert.match(approval.preview,/example/)
    assert.equal(readFileSync(example,'utf8'),'before')
    await decide(approval.id,allow)
    const response = await turn
    if (!allow) {
      assert.deepEqual(response,{error:'Edit denied. The proposed edit was not applied.'})
      assert.deepEqual(await readCopy(),original)
      assert.equal(readFileSync(example,'utf8'),'before')
    }
  }
  assert.equal(readFileSync(example,'utf8'),'after')
  assert.deepEqual(await edit(502),{error:'Agent failed'})
  console.log('Server checks passed')
} finally {
  probe.close()
  await stop()
  rmSync(home,{recursive:true})
}
