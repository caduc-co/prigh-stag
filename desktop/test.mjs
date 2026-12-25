import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

async function until(child, check) {
  for (let i = 0; i < 300; i++) {
    assert.equal(child.exitCode, null, 'Desktop exited early')
    const value = await check()
    if (value) return value
    await delay(50)
  }
  assert.fail('Timed out waiting for browser')
}

async function exercise(t, real, interrupt) {
  const home = mkdtempSync(resolve('desktop/.test-'))
  const browser = home + '/browser ; false'
  const log = home + '/args'
  writeFileSync(home + '/proof.txt', 'desktop workspace marker')
  writeFileSync(browser, `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$PRIGH_HOME/args"
${real ? 'exec chromium --headless --remote-debugging-port=0 "$@"' : `exec node <<'NODE'
process.on('SIGUSR2', () => process.exit(0))
require('node:fs').writeFileSync(process.env.PRIGH_HOME + '/pid', String(process.pid))
setTimeout(() => process.exit(1), 30000)
NODE`}
`, { mode: 0o700 })
  const child = spawn(process.execPath, ['dist/desktop.mjs'], {
    env: { ...process.env, PRIGH_BROWSER: browser, PRIGH_HOME: home,
      PRIGH_WORKSPACE: home, PRIGH_FAUX: '1', PORT: 'invalid' },
    stdio: 'inherit'
  })
  const closed = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null) child.kill()
    await closed
    rmSync(home, { recursive: true, force: true })
  })
  const args = await until(child, () => existsSync(log) && readFileSync(log, 'utf8').trim())
  const url = args.match(/^--app=(http:\/\/127\.0\.0\.1:[1-9]\d*)$/m)[1]
  const profile = args.match(/^--user-data-dir=(.+)$/m)[1]
  assert.ok(existsSync(profile))
  assert.match(await (await fetch(url)).text(), /<title>Prigh<\/title>/)
  if (real) {
    await until(child, async () => {
      const file = profile + '/DevToolsActivePort'
      if (!existsSync(file)) return
      const port = parseInt(readFileSync(file, 'utf8'))
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
      return pages.some(page => page.url === url + '/' && page.title === 'Prigh')
    })
  } else {
    const post = async (path, data) => (await fetch(url + '/api/sessions' + path, {
      method: 'POST', headers: { 'X-Prigh': '1' }, body: JSON.stringify(data)
    })).json()
    const { id } = await post('', {})
    const reply = await post('/' + id + '/messages', { content: 'read proof.txt' })
    assert.match(JSON.stringify(reply), /desktop workspace marker/)
  }
  const pid = real ? null : Number(readFileSync(home + '/pid'))
  if (interrupt) child.kill()
  else process.kill(pid, 'SIGUSR2')
  assert.deepEqual(await closed, [0, null])
  if (pid) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.equal(existsSync(profile), false)
  await assert.rejects(fetch(url))
}

test('browser exit stops the server', t => exercise(t, false, false))
test('SIGTERM closes the desktop', t => exercise(t, false, true))
test('headless Chromium opens the app', { skip: !process.env.PRIGH_TEST_CHROMIUM },
  t => exercise(t, true, true))
