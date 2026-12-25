import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('memory opt-in and request compaction preserve recent turns', async t => {
  const home = mkdtempSync(join(tmpdir(),'prigh-context-'))
  const requests = []
  const mock = createServer(async (req,res) => {
    let input = ''
    for await (const chunk of req) input += chunk
    const payload = JSON.parse(input)
    requests.push(payload)
    const content = payload.tools ? 'answer' : 'recap'
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content}}]}))
  })
  t.after(() => {
    mock.close()
    rmSync(home,{recursive:true,force:true})
  })
  mock.listen(0,'127.0.0.1')
  await once(mock,'listening')
  const env = {PATH:process.env.PATH, PRIGH_HOME:home, PRIGH_WORKSPACE:home, OPENAI_API_KEY:'test',
    OPENAI_BASE_URL:'http://127.0.0.1:'+mock.address().port, PRIGH_COMPACT_BYTES:'1024'}
  const run = (...args) => promisify(execFile)('./prigh',args,{env,timeout:10000})
  await run('memory','set','preference','prefer brief replies')
  await run('hello')
  assert.doesNotMatch(JSON.stringify(requests[0]),/prefer brief replies/)
  await run('memory','on')
  const history = ['x'.repeat(2000),'reply','recent','next','newer','ok','latest']
    .map((content,i)=>({role:i%2?'assistant':'user',content}))
  const answer = promisify(execFile)(process.execPath,['dist/agent.mjs'],{env,timeout:10000})
  answer.child.stdin.end(JSON.stringify(history)+'\n')
  assert.equal((await answer).stdout.trim(),'answer')
  assert.equal(requests.length,3)
  assert.equal(requests[1].tools,undefined)
  assert.match(requests[2].messages[0].content,/prefer brief replies/)
  assert.equal(requests[2].messages[2].content,'recap')
  assert.deepEqual(requests[2].messages.slice(-5),history.slice(-5))
  await run('memory','forget','preference')
  await run('goodbye')
  assert.doesNotMatch(JSON.stringify(requests.at(-1)),/prefer brief replies/)
})
