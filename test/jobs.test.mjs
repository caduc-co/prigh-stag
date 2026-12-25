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
  for (const line of ['/bg', '/bg -i', '/input', '/input 1', '/input bad text', '/eof 1 extra', '/kill abc', '/output', '/jobs extra']) {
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

async function waitForOutput(send, id, pattern) {
  let output
  for (let i = 0; i < 100; i++) {
    output = await send('/output ' + id)
    if (pattern.test(output)) return output
    await delay(20)
  }
  assert.match(output, pattern)
}

test('interactive input echoes before EOF and drains in order', {timeout: 10000}, async t => {
  const {send, child, exited} = await terminal(t)
  assert.match(await send('/input 99 hello'), /No such job/)
  assert.match(await send('/bg -i cat; echo done'), /started/)
  assert.match(await send('/input 1 λ  β $HOME'), /input sent/)
  await waitForOutput(send, 1, /\nλ  β \$HOME\n/)
  assert.match(await send('/input 1 second'), /input sent/)
  assert.match(await send('/eof 1'), /stdin closed/)
  assert.match(await send('/input 1 late'), /closed|finished/)
  assert.match(await send('/eof 1'), /closed|finished/)
  const output = await waitForOutput(send, 1, /exited 0/)
  assert.match(output, /\nλ  β \$HOME\nsecond\ndone\n/)
  assert.match(await send('/bg cat; echo ignored'), /started/)
  await waitForOutput(send, 2, /exited 0.*\nignored\n/)
  child.stdin.end('/quit\n')
  assert.deepEqual(await exited, [0, null])
})

test('a blocked reader cannot stall input or queue unlimited lines', {timeout: 10000}, async t => {
  const {send, child, exited} = await terminal(t)
  await send('/bg sleep 15')
  assert.match(await send('/input 1 text'), /unavailable/)
  assert.match(await send('/eof 1'), /unavailable/)
  await send('/bg -i sleep 15')
  assert.match(await send('/input 2 ' + 'λ'.repeat(2048)), /too long/)
  const line = '/input 2 ' + 'x'.repeat(process.platform === 'linux' ? 4095 : 511)
  assert.match(await send(line), /input sent/)
  let response
  for (let i = 0; i < 512; i++) {
    response = await send(line)
    if (response.includes('full')) break
  }
  assert.match(response, /full/)
  assert.match(await send('/kill 2'), /killed/)
  assert.match(await send('/input 2 late'), /finished/)
  child.stdin.end('/quit\n')
  assert.deepEqual(await exited, [0, null])
})

for (const mode of ['quit', 'EOF', 'SIGINT']) {
  test('cleans up jobs on ' + mode, {timeout: 10000}, async t => {
    const {send, child, cwd, exited} = await terminal(t)
    await send('/bg -i touch ready; sleep 0.5; touch leaked')
    for (let i = 0; i < 100 && !existsSync(join(cwd, 'ready')); i++) await delay(10)
    assert.ok(existsSync(join(cwd, 'ready')))
    if (mode === 'SIGINT') child.kill('SIGINT')
    else child.stdin.end(mode === 'quit' ? '/quit\n' : '')
    assert.deepEqual(await exited, mode === 'SIGINT' ? [null, 'SIGINT'] : [0, null])
    await delay(650)
    assert.deepEqual(readdirSync(cwd), ['ready'])
  })
}
