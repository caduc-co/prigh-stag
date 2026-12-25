import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('ask mode only prompts on the interactive standalone terminal', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'prigh-approval-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const file = join(dir, 'example')
  writeFileSync(file, 'before')
  const env = {PATH:process.env.PATH, SHELL:'/bin/sh', PRIGH_WORKSPACE:dir,
    PRIGH_FAUX:'1', PRIGH_MODE:'ask', PRIGH_INTERACTIVE:'1'}
  const command = 'edit example before => after'
  const onceOnly = spawnSync('./prigh', [command], {env, timeout:5000})
  assert.equal(onceOnly.status, 1)
  assert.equal(readFileSync(file, 'utf8'), 'before')
  const interactive = spawn('script', ['-qefc', 'exec ./prigh', '/dev/null'], {env, timeout:10000})
  let output = '', step = 0
  interactive.stdout.setEncoding('utf8').on('data', s => {
    output += s
    if (step === 0 && output.includes('you ›')) {
      step++
      interactive.stdin.write(command + '\n')
    } else if (step === 1 && output.includes('[y/N]')) {
      step++
      interactive.stdin.write('y\n')
    } else if (step === 2 && output.includes('Edited "example"')) {
      step++
      interactive.stdin.write('/quit\n')
    }
  })
  const [code] = await once(interactive, 'close')
  assert.equal(code, 0, output)
  assert.equal(step, 3, output)
  assert.equal(readFileSync(file, 'utf8'), 'after')
})
