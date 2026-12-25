import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('TTY completes workspace paths and slash commands', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'prigh-editor-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  writeFileSync(join(cwd,'sample.txt'),'sample')
  const child = spawn('script',['-qefc','exec ./prigh --tui -faux','/dev/null'], {
    env:{PATH:process.env.PATH,SHELL:'/bin/sh',PRIGH_WORKSPACE:cwd},timeout:8000
  })
  let log = '', step = 0
  child.stdout.setEncoding('utf8').on('data',part=>{
    log += part
    if (!step && log.includes('you ›')) {
      step++
      child.stdin.write('show @sam')
    } else if (step===1 && log.includes('show @sam')) {
      step++
      child.stdin.write('\t')
    } else if (step===2 && log.includes('sample.txt')) {
      step++
      child.stdin.write('\r')
    } else if (step===3 && /Faux: show @sample\.txt[\s\S]*you ›/.test(log)) {
      step++
      child.stdin.write('/qu')
    } else if (step===4 && log.endsWith('/qu')) {
      step++
      child.stdin.write('\t')
    } else if (step===5 && log.endsWith('/quit')) {
      step++
      child.stdin.write('\r')
    }
  })
  const [code] = await once(child,'close')
  assert.equal(step,6,log)
  assert.equal(code,0,log)
  assert.ok(!log.includes('Faux: /qu'))
})
