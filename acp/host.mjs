import { isUtf8 } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from 'node:fs'

// Stag strings represent UTF-8 bytes as Latin-1 code units.
const bytes = s => Buffer.from(s).toString('latin1')
const utf8 = s => Buffer.from(s, 'latin1').toString()
const children = new Map()

const root = resolve(process.env.PRIGH_HOME || resolve(homedir(), '.prigh-stag'), 'acp')
const attempt = fn => {
  try { return { $tag: 'Ok', _0: bytes(fn()) } }
  catch (e) { return { $tag: 'Error', _0: bytes(e.code || 'Storage error') } }
}

// Node's decoder tolerates invalid characters and padding. Require a round trip.
export function base64Size(data, magic) {
  const raw = Buffer.from(data, 'base64')
  if (raw.subarray(0, magic.length / 2).toString('hex') !== magic) return -1n
  return raw.toString('base64') === data ? BigInt(raw.length) : -1n
}

export const uuid = () => randomUUID()
export const timestamp = () => new Date().toISOString()
export const workspacePath = cwd => attempt(() => {
  const pinned = process.env.PRIGH_WORKSPACE
  const path = realpathSync(utf8(cwd) || pinned || '.')
  if (!statSync(path).isDirectory() || (pinned && path !== realpathSync(pinned)))
    throw new Error('Invalid workspace')
  return path
})

function directory(cwd) {
  const dir = resolve(root, createHash('sha256').update(utf8(cwd)).digest('hex'))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid directory')
  return dir
}

export const validKey = key => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)
export const keys = cwd => attempt(() =>
  JSON.stringify(readdirSync(directory(cwd)).filter(validKey)))
export const readRecord = (cwd, key) => attempt(() => {
  if (!validKey(key)) throw new Error('Invalid key')
  const file = resolve(directory(cwd), key)
  if (!lstatSync(file).isFile()) throw new Error('Invalid file')
  return readFileSync(file, 'utf8')
})
export const writeRecord = (cwd, key, data) => attempt(() => {
  if (!validKey(key)) throw new Error('Invalid key')
  const file = resolve(directory(cwd), key)
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, utf8(data), { flag: 'wx', mode: 0o600 })
  try { renameSync(temp, file) }
  finally { rmSync(temp, { force: true }) }
  return ''
})

export function listen(receive) {
  createInterface({ input: process.stdin, crlfDelay: Infinity })
    .on('line', line => receive(bytes(line)))
}

export function send(line) {
  process.stdout.write(utf8(line) + '\n')
}

export function answer(key, line) {
  const child = children.get(key)
  if (!child) return
  clearTimeout(child.timer)
  child.timer = undefined
  child.stdio[4].write(utf8(line) + '\n')
}

export function cancel(key) {
  const child = children.get(key)
  children.delete(key)
  clearTimeout(child?.timer)
  child?.kill('SIGKILL')
}

export function run(key, cwd, history, receive, propose, expire, done) {
  const workspace = utf8(cwd)
  const stream = process.env.PRIGH_STREAM !== '0'
  let child
  const fail = message => done({ $tag: 'Error', _0: bytes(message) })
  try {
    const env = { ...process.env, PRIGH_WORKSPACE: workspace, PRIGH_APPROVAL_FD: '4', PRIGH_STREAM: stream ? '1' : '0' }
    delete env.PRIGH_INTERACTIVE
    child = spawn(process.execPath, [resolve(process.argv[1], '../agent.mjs')], {
      cwd: workspace, env,
      stdio: ['pipe', 'pipe', 'inherit', stream ? 'pipe' : 'ignore', 'pipe']
    })
  } catch (error) {
    fail(error.message)
    return
  }
  children.set(key, child)
  let output = '', failure
  if (stream) {
    // Keep draining fd 3 after the terminal's 1 MiB preview limit.
    let pending = '', remaining = 1024 * 1024
    const preview = child.stdio[3]
    preview.on('error', () => { remaining = 0 })
    preview.setEncoding('latin1').on('data', chunk => {
      if (remaining <= 0 || children.get(key) !== child || failure) return
      const lines = (pending + chunk.slice(0, remaining)).split('\n')
      remaining -= chunk.length
      pending = lines.pop()
      for (const line of lines) {
        if (isUtf8(Buffer.from(line, 'latin1'))) receive(line)
      }
    })
  }
  const pipe = child.stdio[4]
  function abort() {
    failure = 'Invalid approval channel'
    child.kill('SIGKILL')
  }
  pipe.on('error', abort)
  let buffer = ''
  pipe.on('data', chunk => {
    if (children.get(key) !== child || failure) return
    buffer += chunk.toString('latin1')
    // JSON escaping can expand each preview byte to six bytes.
    if (buffer.length > 6 * 262144 + 128) return abort()
    const end = buffer.indexOf('\n')
    if (end < 0) return
    if (end !== buffer.length - 1 || child.timer) return abort()
    const line = buffer.slice(0, end)
    buffer = ''
    if (!isUtf8(Buffer.from(line, 'latin1'))) return abort()
    if (!propose(line)) return abort()
    child.timer = setTimeout(() => expire(), 300000)
  })
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
  child.on('error', error => { failure = error.message })
  child.stdin.on('error', error => { failure = error.message })
  child.on('close', (code, signal) => {
    if (children.get(key) !== child) return
    children.delete(key)
    if (child.timer || buffer) failure = 'Incomplete approval exchange'
    clearTimeout(child.timer)
    if (failure || code !== 0) fail(failure || 'Agent exited with ' + (signal || code))
    else done({ $tag: 'Ok', _0: bytes(output.replace(/\r?\n$/, '')) })
  })
  child.stdin.end(utf8(history) + '\n')
}
