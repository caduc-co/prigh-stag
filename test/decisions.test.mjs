import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('agent requires an affirmative decision matching this exact edit', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'prigh-decisions-'))
  t.after(() => rmSync(cwd,{recursive:true,force:true}))
  const target = join(cwd,'example')
  for (const decision of ['disconnect','deny','wrong id','string','stale','allow']) {
    writeFileSync(target,'before')
    const child = spawn(process.execPath,['dist/agent.mjs'],{
      stdio:['pipe','pipe','pipe','ignore','pipe'], timeout:5000,
      env:{PRIGH_APPROVAL_FD:'4', PRIGH_MODE:'ask', PRIGH_FAUX:'1',PRIGH_WORKSPACE:cwd}
    })
    const closed = once(child,'close')
    const socket = child.stdio[4]
    let seen = false
    createInterface({input:socket}).once('line', line => {
      const {id,preview} = JSON.parse(line)
      assert.ok(id)
      assert.match(preview,/before/)
      assert.match(preview,/after/)
      seen = true
      if (decision === 'disconnect') return socket.end()
      if (decision === 'stale') writeFileSync(target,'changed')
      socket.write(JSON.stringify({id:decision === 'wrong id' ? 'old' : id,
        allow:decision === 'string' ? 'true' : decision !== 'deny'})+'\n')
    })
    child.stdin.end(JSON.stringify([{role:'user',content:'edit example before => after'}])+'\n')
    const [code] = await closed
    assert.ok(seen,decision)
    assert.equal(code,decision === 'allow' ? 0 : 1,decision)
    assert.equal(readFileSync(target,'utf8'),decision === 'stale' ? 'changed' :
      decision === 'allow' ? 'after' : 'before')
  }
})
