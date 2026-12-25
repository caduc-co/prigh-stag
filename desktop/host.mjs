import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const groups = []
const flags = []
let directory, deadline, closing = false

// Each child leads a separate process group so outstanding agent turns
// and browser helpers receive the same termination signal.
function signalGroups(signal) {
  for (const pid of groups) {
    try { process.kill(-pid, signal) }
    catch (error) { if (error.code !== 'ESRCH') console.error(error) }
  }
}

export function shutdown(ok) {
  if (closing) return
  closing = true
  clearTimeout(deadline)
  process.exitCode = ok ? 0 : 1
  signalGroups('SIGTERM')
  setTimeout(() => signalGroups('SIGKILL'), 2000).unref()
}

function launch(command, args, env, output, ended) {
  const child = spawn(command, args, {
    detached: true, env, stdio: ['ignore', output, 'inherit']
  })
  if (child.pid) groups.push(child.pid)
  child.once('error', error => {
    console.error(error.message)
    shutdown(false)
  })
  child.once('exit', code => {
    if (!closing) ended(code === 0)
  })
  return child
}

export function profile() {
  directory = mkdtempSync(join(resolve(tmpdir()), 'prigh-desktop-'))
  return directory
}

export function flag(value) { flags.push(value) }
export function openWindow(browser, ended) {
  launch(process.env.PRIGH_BROWSER || browser, flags, process.env, 'ignore', ended)
}

export function startServer(port, ready, stopped) {
  const workspace = resolve(process.env.PRIGH_WORKSPACE || process.cwd())
  if (!statSync(workspace).isDirectory()) throw Error('Expected a workspace directory')
  process.once('exit', () => {
    signalGroups('SIGKILL')
    if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => shutdown(true))

  const script = resolve(process.argv[1], '..', 'server.mjs')
  const server = launch(process.execPath, [script], {
    ...process.env, PRIGH_WORKSPACE: workspace, PORT: port
  }, 'pipe', stopped)
  deadline = setTimeout(stopped, 15000)
  createInterface({ input: server.stdout }).once('line', line => {
    if (closing) return
    clearTimeout(deadline)
    const match = /^Listening on http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(line)
    if (!match || Number(match[1]) > 65535) return stopped()
    ready(match[1])
  })
}
