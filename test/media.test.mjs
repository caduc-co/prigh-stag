import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const image = 'data:image/png;base64,'+png

test('image messages use provider-native blocks, invalid attachments stay local', async t => {
  const calls = []
  const mock = createServer(async (req,res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push(JSON.parse(raw))
    const content = [{type:'text',text:'seen'}]
    res.end(JSON.stringify({status:'completed',content,
      choices:[{message:{content:'seen'}}],
      output:[{type:'message',content:[{type:'output_text',text:'seen'}]}]}))
  })
  t.after(()=>mock.close())
  mock.listen(0,'127.0.0.1')
  await once(mock,'listening')
  async function run(provider,images=[image]) {
    const key = provider==='responses' ? 'OPENAI' : provider.toUpperCase()
    const child = promisify(execFile)(process.execPath,['dist/agent.mjs'],{timeout:10000,env:{
      PATH:process.env.PATH,PRIGH_MEMORY:'0',PRIGH_MODE:'chat',PRIGH_PROVIDER:provider,
      [key+'_API_KEY']:'test',[key+'_BASE_URL']:'http://127.0.0.1:'+mock.address().port
    }})
    child.child.stdin.end(JSON.stringify([{role:'user',content:'describe',images}])+'\n')
    assert.equal((await child).stdout.trim(),'seen')
    return calls.at(-1)
  }
  const chat = await run('openai')
  assert.deepEqual(chat.messages[0].content,[{type:'text',text:'describe'},
    {type:'image_url',image_url:{url:image}}])
  const responses = await run('responses')
  assert.deepEqual(responses.input[0].content,[{type:'input_text',text:'describe'},
    {type:'input_image',image_url:image}])
  const anthropic = await run('anthropic')
  assert.deepEqual(anthropic.messages[0].content[1],{type:'image',
    source:{type:'base64',media_type:'image/png',data:png}})
  const deepseek = await run('deepseek')
  assert.match(deepseek.messages[0].content,/omitted/)
  assert.ok(!JSON.stringify(deepseek).includes(png))
  for (const bad of [['https://example.org'],[image+'!'],Array(4).fill(image)])
    await assert.rejects(run('openai',bad), /Invalid image attachment/)
  assert.equal(calls.length,4)
  const dir = mkdtempSync(join(tmpdir(),'prigh-image-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'test.png'),Buffer.from(png,'base64'))
  const env = {PATH:process.env.PATH,OPENAI_API_KEY:'mock',PRIGH_MEMORY:'0',
    OPENAI_BASE_URL:'http://127.0.0.1:'+mock.address().port}
  await promisify(execFile)('./prigh',['-cwd',dir,'--image','test.png','describe'],{env})
  assert.deepEqual(calls.at(-1).messages,chat.messages)
  await assert.rejects(promisify(execFile)('./prigh',['-cwd',dir,'--image','absent','test'],{env}))
  assert.equal(calls.length,5)
})
