import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

async function fixture(t, respond) {
  const cwd = mkdtempSync(join(tmpdir(), 'prigh-extensions-'))
  const requests = []
  const mock = createServer(async (req,res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push(body)
    const message = respond(body)
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{message}]}))
  })
  t.after(() => {
    mock.close()
    rmSync(cwd, {recursive:true, force:true})
  })
  mock.listen(0,'127.0.0.1')
  await once(mock,'listening')
  const env = {PATH:process.env.PATH, PRIGH_PROVIDER:'deepseek', DEEPSEEK_API_KEY:'test',
    DEEPSEEK_BASE_URL:'http://127.0.0.1:' + mock.address().port}
  async function run(line, overrides = {}) {
    const result = await promisify(execFile)('./prigh',['-cwd',cwd,'--',line],{
      env:{...env,...overrides},timeout:15000
    })
    return result.stdout.trim()
  }
  return {run,cwd,requests}
}

const answer = content => ({role:'assistant',content})
const call = (name,args) => ({role:'assistant',content:null,
  tool_calls:[{id:'id',type:'function',function:{name,arguments:JSON.stringify(args)}}]})

test('workspace skills are listed, hidden and invoked explicitly', async t => {
  const {run,cwd,requests} = await fixture(t, () => answer('done'))
  for (const name of ['auto','manual']) {
    const root = join(cwd,'.agents','skills','nested',name)
    mkdirSync(root,{recursive:true})
    writeFileSync(join(root,'SKILL.md'), ['---','name: '+name,'description: a skill',
      'disable-model-invocation: '+(name==='manual'),'---','Skill body'].join('\n'))
  }
  assert.match(await run('/skills'), /manual/)
  assert.equal(requests.length,0)
  await run('hello')
  assert.equal(requests[0].model,'deepseek-chat')
  assert.match(requests[0].messages[0].content, /skill:auto/)
  assert.doesNotMatch(requests[0].messages[0].content, /manual/)
  await run('/skill:manual λ')
  assert.match(requests[1].messages.at(-1).content,/Skill body\nλ/)
  await assert.rejects(run('/skill:missing'))
  assert.equal(requests.length,2)
})

test('read-only child and opted-in MCP calls round trip through the provider', async t => {
  const {run,cwd,requests} = await fixture(t, body => {
    const last = body.messages.at(-1)
    if (last.role === 'tool') return answer(last.content)
    if (last.content === 'inspect') return answer('child answer')
    if (last.content === 'delegate') return call('subagent',{task:'inspect'})
    return call('mcp_call',{server:'demo',tool:'echo',arguments:'{"value":"hello"}'})
  })
  const config = join(cwd,'config.json')
  writeFileSync(config,JSON.stringify({mcpServers:{demo:{command:process.execPath,
    args:[resolve('mcp/test.mjs'),'server'],env:{PREFIX:'✓'}}}}))
  const opts = {PRIGH_DELEGATE:'1',PRIGH_MCP_CONFIG:config,PRIGH_ALLOW_MCP:'1',PRIGH_MODE:'auto-edit'}
  assert.equal(await run('delegate',opts),'child answer')
  assert.ok(requests[0].tools.some(t=>t.function.name==='subagent'))
  assert.ok(!requests[1].tools.some(t=>/edit|subagent|mcp/.test(t.function.name)))
  assert.match(await run('call',opts),/✓hello/)
  assert.match(await run('call',{...opts,PRIGH_MODE:'plan'}),/disabled/)
})
