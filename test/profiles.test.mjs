import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

test('custom providers use only their own key and trusted configuration', async t => {
  const dir = mkdtempSync(join(tmpdir(),'prigh-profiles-'))
  const file = join(dir,'providers.json')
  const received = []
  const mock = createServer((req,res) => {
    req.resume()
    received.push(req.headers)
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'ok'}}]}))
  })
  t.after(() => {mock.close();rmSync(dir,{recursive:true,force:true})})
  mock.listen(0,'127.0.0.1')
  await once(mock,'listening')
  const base_url = 'http://127.0.0.1:'+mock.address().port+'/v1'
  const save = config => writeFileSync(file,JSON.stringify({providers:{'my-proxy':config}}))
  const run = (overrides={}) => promisify(execFile)('./prigh',['hello'],{timeout:10000,env:{
    PATH:process.env.PATH, PRIGH_WORKSPACE:dir, PRIGH_HOME:dir, PRIGH_PROVIDER:'my-proxy',
    OPENAI_API_KEY:'must-not-send',PRIGH_PROVIDERS:file, PRIGH_MODEL:'example',...overrides}})
  save({base_url,headers:{'X-Team':'docs'}})
  await run()
  await run({MY_PROXY_API_KEY:'mock'})
  assert.equal(received[0].authorization,undefined)
  assert.equal(received[1].authorization,'Bearer mock')
  assert.equal(received[0]['x-team'],'docs')
  save({base_url,headers:{Authorization:'override'}})
  await assert.rejects(run())
  await assert.rejects(run({PRIGH_PROVIDER:'missing'}))
  assert.equal(received.length,2)
})
