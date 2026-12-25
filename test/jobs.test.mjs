import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

async function terminal(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'prigh-test-'))
  const child = spawn('./prigh', ['-cwd', cwd, '-faux'], {
    env: {PATH: process.env.PATH, TMPDIR: cwd}, stdio: ['pipe', 'pipe', 'inherit']
  })
  const exited = once(child, 'exit')
  t.after(() => {
    if (child.exitCode === null && !child.signalCode) child.kill()
    rmSync(cwd, {recursive: true, force: true})
  })
  child.stdout.setEncoding('utf8')
  const chunks = child.stdout[Symbol.asyncIterator]()
  async function send(line) {
    if (line !== undefined) child.stdin.write(line + '\n')
    let text = ''
    while (!text.endsWith('you › ')) {
      const chunk = await chunks.next()
      assert.ok(!chunk.done, 'terminal exited before prompt')
      text += chunk.value
    }
    return text
  }
  await send()
  return {cwd, child, send, exited}
}

test('standalone job commands stay local and preserve shell arguments', {timeout: 10000}, async t => {
  const {send, child, exited} = await terminal(t)
  assert.match(await send('/jobs'), /No jobs/)
  for (const line of ['/bg', '/kill abc', '/output', '/jobs extra']) {
    assert.match(await send(line), /Usage:/)
  }
  assert.match(await send('/kill 999'), /No such job/)
  assert.match(await send('/jobsx'), /Faux: \/jobsx/)
  assert.match(await send('/bg echo "λ  β"; echo error >&2; exit 7'), /\[1\] started/)
  assert.match(await send('/bg sleep 10'), /\[2\] started/)
  for (let i = 0; i < 100; i++) {
    if ((await send('/jobs')).includes('exited 7')) break
    await delay(20)
  }
  assert.match(await send('/jobs'), /\[1\] exited 7.*\n\[2\] running/)
  assert.match(await send('/output 1'), /\nλ  β\nerror\n/)
  assert.match(await send('/kill 2'), /\[2\] killed/)
  assert.match(await send('/jobs'), /\[2\] killed/)
  child.stdin.end('/quit\n')
  assert.deepEqual(await exited, [0, null])
})

for (const mode of ['quit', 'EOF', 'SIGINT']) {
  test('cleans up jobs on ' + mode, {timeout: 10000}, async t => {
    const {send, child, cwd, exited} = await terminal(t)
    await send('/bg touch ready; sleep 0.5; touch leaked')
    for (let i = 0; i < 100 && !existsSync(join(cwd, 'ready')); i++) await delay(10)
    assert.ok(existsSync(join(cwd, 'ready')))
    if (mode === 'SIGINT') child.kill('SIGINT')
    else child.stdin.end(mode === 'quit' ? '/quit\n' : '')
    assert.deepEqual(await exited, mode === 'SIGINT' ? [null, 'SIGINT'] : [0, null])
    await delay(650)
    assert.deepEqual(readdirSync(cwd), ['ready'])
  })
}
