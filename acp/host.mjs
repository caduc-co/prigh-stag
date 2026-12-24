import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'

// Stag strings represent UTF-8 bytes as Latin-1 code units.
const bytes = s => Buffer.from(s).toString('latin1')
const utf8 = s => Buffer.from(s, 'latin1').toString()
const children = new Map()

export function listen(receive) {
  createInterface({ input: process.stdin, crlfDelay: Infinity })
    .on('line', line => receive(bytes(line)))
}

export function send(line) {
  process.stdout.write(utf8(line) + '\n')
}

export function cancel(key) {
  const child = children.get(key)
  children.delete(key)
  child?.kill('SIGKILL')
}

export function run(key, cwd, history, done) {
  const workspace = resolve(process.env.PRIGH_WORKSPACE || utf8(cwd) || process.cwd())
  let child
  const fail = message => done({ $tag: 'Error', _0: bytes(message) })
  try {
    child = spawn(process.execPath, [resolve(process.argv[1], '../agent.mjs')], {
      cwd: workspace, env: { ...process.env, PRIGH_WORKSPACE: workspace },
      stdio: ['pipe', 'pipe', 'inherit']
    })
  } catch (error) {
    fail(error.message)
    return
  }
  children.set(key, child)
  let output = '', failure
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.on('error', error => { failure = error.message })
  child.stdin.on('error', error => { failure = error.message })
  child.on('close', (code, signal) => {
    if (children.get(key) !== child) return
    children.delete(key)
    if (failure || code !== 0) fail(failure || 'Agent exited with ' + (signal || code))
    else done({ $tag: 'Ok', _0: bytes(output) })
  })
  child.stdin.end(utf8(history) + '\n')
}
