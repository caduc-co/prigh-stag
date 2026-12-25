import * as fs from 'node:fs'
import {isatty} from 'node:tty'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import { createInterface } from 'node:readline'
import {Readable} from 'node:stream'
import {Socket} from 'node:net'

// Stag strings carry UTF-8 bytes in Latin-1 code units.
const bytes = s => Buffer.from(s).toString('latin1')
const text = s => Buffer.from(s, 'latin1').toString()
export const agentEnv = key => bytes(process.env[text(key)] || '')

export async function agentStart(run) {
  for await (const line of createInterface({input: process.stdin})) {
    process.stdin.pause()
    run(bytes(line))
    return
  }
  console.error('Missing input')
  process.exitCode = 1
}

let preview
export function agentPreview(line) {
  if (!preview) {
    preview = new Socket({fd: 3, readable: false, writable: true})
    preview.on('error', () => preview.destroy())
    preview.unref()
  }
  if (!preview.destroyed) preview.write(Buffer.from(line, 'latin1'))
}

export async function agentPost(url, headers, body, streaming, line, finish, receive) {
  try {
    const res = await fetch(text(url), {
      method: 'POST', headers: JSON.parse(text(headers)), body: text(body),
      redirect: 'error', signal: AbortSignal.timeout(90000)
    })
    if (!res.ok) throw Error('HTTP ' + res.status)
    if (streaming && /^text\/event-stream\b/i.test(res.headers.get('content-type'))) {
      const input = Readable.fromWeb(res.body)
      try {
        for await (const part of createInterface({input, crlfDelay: Infinity})) {
          if (line(bytes(part))) break
        }
        finish()
      } finally {
        input.destroy()
      }
    } else {
      receive(bytes(await res.text()))
    }
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}

function workspace() {
  return fs.realpathSync(process.env.PRIGH_WORKSPACE || '.')
}

function resolveSafe(name, base = workspace()) {
  if (path.isAbsolute(name) || name.split('/').includes('..'))
    throw Error('Expected a workspace-relative path')
  let file = base
  for (const part of name.split('/')) {
    if (!part || part === '.') continue
    if (part === '.git') throw Error('Git metadata is outside the tool scope')
    file = path.join(file, part)
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('Symlink refused')
  }
  return file
}

function read(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
    throw Error('Expected a regular file with one link up to 1 MiB')
  return new TextDecoder('utf8', {fatal:true, ignoreBOM:true}).decode(fs.readFileSync(file))
}

function attempt(fn) {
  try { return {$tag:'Ok', _0:bytes(fn())} }
  catch (e) { return {$tag:'Error', _0:bytes(e.message)} }
}

export const agentReview = command => attempt(() => {
  const cwd = resolveSafe('.')
  const options = {
    cwd, env: {PATH: process.env.PATH, PRIGH_WORKSPACE: cwd, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false'},
    encoding: 'utf8', timeout: 10000, maxBuffer: 256 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], options).trimEnd()
  if (root !== cwd) throw Error('Select the repository root as the workspace')
  const review = fileURLToPath(new URL('../dist/review.mjs', import.meta.url))
  return execFileSync(process.execPath, [review, command], options) || 'No changes'
})

export const agentRead = name => attempt(() => read(resolveSafe(text(name))))
function newTarget(name) {
  const leaf = path.basename(name)
  if (!leaf || ['.', '..', '.git'].includes(leaf) || path.isAbsolute(name) || name.endsWith('/'))
    throw Error('Expected a new workspace file')
  return path.join(resolveSafe(path.dirname(name)), leaf)
}

export const agentTarget = (name, create) => attempt(() =>
  create ? newTarget(text(name)) : resolveSafe(text(name)))

export const agentCreate = (name, approved, data) => attempt(() => {
  const file = newTarget(text(name))
  if (approved && bytes(file) !== approved) throw Error('Target changed')
  if (data.length > 1024 * 1024) throw Error('File exceeds 1 MiB')
  const tmp = path.join(path.dirname(file), '.prigh-' + randomUUID())
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, Buffer.from(data, 'latin1'))
    fs.fsyncSync(fd)
    fs.linkSync(tmp, file)
  } finally {
    fs.closeSync(fd)
    fs.unlinkSync(tmp)
  }
  return 'Created ' + text(name)
})

// Quote bytes reversibly, including terminal controls and Unicode direction marks.
export const agentQuote = s => JSON.stringify(s).replace(/[^\x20-\x7e]/g,
  c => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'))

export const proposalId = () => randomUUID()

// Dedicated socket inherited only from a client that handles approval requests.
// Never consume decisions from the conversation input or provider response.
export const proposalExchange = line => attempt(() => {
  const fd = 4
  if (process.env.PRIGH_APPROVAL_FD !== '4' || !fs.fstatSync(fd).isSocket())
    throw Error('Missing approval channel')
  fs.writeFileSync(fd, Buffer.from(line + '\n', 'latin1'))
  const reply = Buffer.alloc(1024)
  let length = 0
  while (length < reply.length) {
    const n = fs.readSync(fd, reply, length, reply.length - length)
    if (!n) break
    length += n
    const end = reply.indexOf(10)
    if (end === length - 1) return reply.toString('utf8', 0, end)
    if (end !== -1) break
  }
  throw Error('Invalid approval response')
})

export const agentPrompt = preview => attempt(() => {
  const fd = fs.openSync('/dev/tty', 'r+')
  try {
    if (!isatty(fd)) throw Error('Expected a controlling terminal')
    // A pasted second line must never approve a later proposal.
    const check = fs.openSync('/dev/tty', fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
    try {
      fs.readSync(check, Buffer.alloc(4096))
      throw Error('Edit denied: pending terminal input')
    } catch (e) {
      if (e.code !== 'EAGAIN') throw e
    } finally {
      fs.closeSync(check)
    }
    fs.writeFileSync(fd, Buffer.from(preview, 'latin1'))
    const reply = Buffer.alloc(4096)
    const n = fs.readSync(fd, reply)
    return reply.toString('utf8', 0, n)
  } finally {
    fs.closeSync(fd)
  }
})

export const agentWrite = (name, approved, original, data) => attempt(() => {
  const file = resolveSafe(text(name))
  if (approved && (bytes(file) !== approved || bytes(read(file)) !== original))
    throw Error('File changed since read')
  if (data.length > 1024 * 1024) throw Error('Edited file exceeds 1 MiB')
  const stat = fs.lstatSync(file)
  fs.accessSync(file, fs.constants.W_OK)
  if (stat.uid !== process.getuid()) throw Error('Only owned files can be edited')
  // A short write or full disk must leave the original untouched.
  const tmp = path.join(path.dirname(file), '.prigh-' + randomUUID())
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, Buffer.from(data, 'latin1'))
    fs.fchmodSync(fd, stat.mode & 0o777)
    fs.fsyncSync(fd)
    if (resolveSafe(text(name)) !== file || bytes(read(file)) !== original)
      throw Error('File changed since read')
    fs.renameSync(tmp, file)
  } catch (error) {
    fs.rmSync(tmp, {force:true})
    throw error
  } finally {
    fs.closeSync(fd)
  }
  return 'Edited ' + (approved ? agentQuote(name) : text(name))
})

export const agentIndex = (s, sub, start) => BigInt(s.indexOf(sub, Number(start)))

function list(dir) {
  return fs.readdirSync(dir, {withFileTypes:true})
    .map(e => e.name + (e.isDirectory() ? '/' : '')).sort().slice(0, 500).join('\n')
}

export const agentList = name => attempt(() => list(resolveSafe(text(name))))

// Only the skill bindings accept an external base. Keep HOME last even
// when it is also an ancestor of the workspace.
function skillBases() {
  if (process.env.PRIGH_INHERIT_SKILLS !== '1') return []
  const cwd = workspace()
  const home = process.env.HOME && path.isAbsolute(process.env.HOME)
    ? path.resolve(process.env.HOME) : null
  const bases = []
  for (let dir = cwd; dir !== path.dirname(dir);) {
    dir = path.dirname(dir)
    if (dir !== home && !dir.includes('\n')) bases.push(dir)
  }
  if (home && home !== cwd && !home.includes('\n')) {
    try {
      if (fs.realpathSync(home) === home) bases.push(home)
    } catch {} // Missing or inaccessible HOME.
  }
  return bases
}

export const agentSkillBases = () => attempt(() => skillBases().join('\n'))

function skillPath(base, name) {
  base = text(base)
  name = text(name)
  if (!skillBases().includes(base) || !/^\.(sigh|prigh|claude|agents)\/skills(\/|$)/.test(name))
    throw Error('Expected an inherited skill path')
  return resolveSafe(name, base)
}

export const agentSkillList = (base, name) => attempt(() => list(skillPath(base, name)))
export const agentSkillRead = (base, name) => attempt(() => {
  const file = skillPath(base, name)
  if (path.basename(file) !== 'SKILL.md') throw Error('Expected SKILL.md')
  return read(file)
})

export const agentSearch = (name, pattern) => attempt(() => {
  const root = resolveSafe(text(name))
  const query = text(pattern)
  const hits = []
  let remaining = 2000
  function walk(file, depth) {
    const stat = fs.lstatSync(file)
    if (stat.isDirectory()) {
      if (depth >= 24) return
      for (const entry of fs.readdirSync(file)) {
        if (--remaining < 0 || hits.length >= 100) break
        if (entry !== '.git' && entry !== 'node_modules') walk(path.join(file, entry), depth + 1)
      }
    } else if (stat.isFile()) {
      let data
      try { data = read(file) } catch { return }
      const relative = path.relative(resolveSafe('.'), file)
      let n = 0
      for (const line of data.split('\n')) {
        n++
        if (line.includes(query)) hits.push(relative + ':' + n + ':' + line.slice(0, 400))
        if (hits.length >= 100) break
      }
    }
  }
  walk(root, 0)
  if (remaining < 0 || hits.length >= 100) hits.push('[search limit reached]')
  return hits.join('\n')
})
