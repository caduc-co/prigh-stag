import { isUtf8 } from 'node:buffer'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = join(process.env.PRIGH_HOME || join(homedir(), '.prigh-stag'), 'sessions')
const dist = resolve(process.argv[1], '..')
const bytes = s => Buffer.from(s, 'latin1')
const file = id => join(root, id + '.json')

// Fold ASCII only so offsets still address the original UTF-8 bytes.
export const indexOfFolded = (text, lower) =>
  BigInt(text.replace(/[A-Z]/g, c => c.toLowerCase()).indexOf(lower))

export const newId = () => randomUUID()
export const asset = name => readFileSync(join(dist, name), 'latin1')
export function loadSessions(add) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(root)) {
    if (/^[0-9a-f-]{36}\.json$/.test(name))
      add(name.slice(0, -5), readFileSync(join(root, name), 'latin1'))
  }
}

export function saveSession(id, data) {
  const tmp = file(id) + '.' + randomUUID()
  try {
    writeFileSync(tmp, bytes(data), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, file(id))
    return true
  } catch (error) {
    console.error(error)
    try { unlinkSync(tmp) } catch {}
    return false
  }
}
export const removeSession = id => unlinkSync(file(id))

function readLines(pipe, limit, receive) {
  let remaining = Number(limit)
  let pending = ''
  pipe.on('error', () => { remaining = 0 })
  pipe.on('data', chunk => {
    // Continue draining after the cap so a writer never blocks on previews.
    if (!remaining) return
    const data = chunk.subarray(0, remaining)
    remaining -= data.length
    const lines = data.toString('latin1').split('\n')
    lines[0] = pending + lines[0]
    pending = lines.pop()
    if (!remaining) pending = ''
    for (const line of lines) {
      if (isUtf8(bytes(line))) receive(line)
    }
  })
}

const workspace = resolve(process.env.PRIGH_WORKSPACE || process.cwd())
export const chatOnly = () => process.env.PRIGH_MODE === 'chat'

export function base64Size(data, magic) {
  const decoded = Buffer.from(data, 'base64')
  if (!decoded.subarray(0, magic.length / 2).equals(Buffer.from(magic, 'hex'))) return 0n
  return decoded.toString('base64') === data ? BigInt(decoded.length) : 0n
}

export function readWorkspace(path, limit, sink) {
  const raw = bytes(path)
  if (!isUtf8(raw) || !constants.O_NOFOLLOW) return false
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let fd
  try {
    fd = openSync(workspace, flags | constants.O_DIRECTORY)
    // Pin each parent on Linux so renaming it cannot redirect the next open.
    let current = workspace
    const location = () => process.platform === 'linux' ? '/proc/self/fd/' + fd : current
    if (path !== '.') {
      for (const name of raw.toString().split('/')) {
        current = join(location(), name)
        const parent = fd
        fd = openSync(current, flags)
        closeSync(parent)
      }
    }
    const stat = fstatSync(fd)
    if (stat.isDirectory()) {
      for (const entry of readdirSync(location(), {withFileTypes:true, encoding:'buffer'})) {
        if ((entry.isDirectory() || entry.isFile()) && isUtf8(entry.name))
          sink.entry(entry.name.toString('latin1'), entry.isDirectory())
      }
      sink.directory()
    } else {
      if (!stat.isFile() || stat.nlink > 1 || stat.size > Number(limit)) return false
      const buffer = Buffer.allocUnsafe(Number(limit) + 1)
      let size = 0
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, null)
        if (!count) break
        size += count
      }
      const data = buffer.subarray(0, size)
      if (size === buffer.length || data.includes(0) || !isUtf8(data)) return false
      sink.file(data.toString('latin1'))
    }
    return true
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const active = new Set()
const groups = process.platform !== 'win32'

export function runAgent(provider, model, mode, temporary, input, limit, receive, approval, done) {
  const cwd = workspace
  const stream = process.env.PRIGH_STREAM !== '0'
  const env = { ...process.env, PRIGH_WORKSPACE: cwd, PRIGH_STREAM: stream ? '1' : '0' }
  delete env.PRIGH_INTERACTIVE
  env.PRIGH_APPROVAL_FD = '4'
  if (provider) env.PRIGH_PROVIDER = provider
  if (model) env.PRIGH_MODEL = model
  if (mode && env.PRIGH_MODE !== 'chat') env.PRIGH_MODE = mode
  if (temporary) env.PRIGH_MEMORY = '0'
  const child = spawn(process.execPath, [join(dist, 'agent.mjs')], {
    cwd, env, detached: groups,
    stdio: ['pipe', 'pipe', 'ignore', stream ? 'pipe' : 'ignore', 'pipe']
  })
  let failed = false
  const pipe = child.stdio[4]
  let timer, pending = ''
  const clear = () => {
    clearTimeout(timer)
    timer = undefined
    approval.clear()
  }
  // Each POSIX turn owns a process group, including delegate and MCP children.
  // Retire it at exit, before inherited pipes can delay the close event.
  const terminate = () => {
    clear()
    if (!active.delete(terminate)) return
    try {
      if (groups) process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(error)
    }
  }
  if (child.pid > 1) active.add(terminate)
  child.once('exit', terminate)
  const cancel = () => { failed = true; terminate() }
  child.on('error', cancel)
  pipe.on('error', cancel)
  pipe.on('end', clear)
  const respond = line => {
    clearTimeout(timer)
    timer = undefined
    pipe.write(bytes(line + '\n'))
  }
  pipe.on('data', chunk => {
    if (!active.has(terminate)) return
    // One synchronous request at a time. JSON escapes can take six bytes per byte.
    pending += chunk.toString('latin1')
    if (timer || pending.length > 6 * 262144 + 1024) return cancel()
    const end = pending.indexOf('\n')
    if (end < 0) return
    try {
      if (end !== pending.length - 1 || !isUtf8(bytes(pending)) ||
          !approval.propose(pending.slice(0, end), respond)) return cancel()
      pending = ''
      timer = setTimeout(approval.expire, 5 * 60 * 1000)
    } catch {
      cancel()
    }
  })
  child.stdout.on('error', cancel)
  child.stdin.on('error', cancel)
  if (stream) readLines(child.stdio[3], limit, receive)
  const chunks = []
  let size = 0
  child.stdout.on('data', chunk => {
    size += chunk.length
    if (size > 16 * 1024 * 1024) cancel()
    else chunks.push(chunk)
  })
  child.once('close', code => {
    const output = Buffer.concat(chunks)
    if (failed || code !== 0 || !isUtf8(output)) done(false, '')
    else done(true, output.toString('latin1').replace(/\r?\n$/, ''))
  })
  child.stdin.end(bytes(input + '\n'))
  return { cancel }
}

export function serve(handle) {
  process.on('exit', () => {
    for (const terminate of active) terminate()
  })
  process.once('SIGINT', () => process.exit(130))
  process.once('SIGTERM', () => process.exit(143))
  process.once('SIGHUP', () => process.exit(129))
  const server = createServer(async (req, res) => {
    const reply = (status, mime, data) => {
      res.writeHead(Number(status), {
        'Content-Type': mime + '; charset=utf-8',
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
      })
      res.end(bytes(data))
    }
    try {
      const chunks = []
      let size = 0
      const path = req.url.split('?')[0]
      const limit = req.method === 'POST' && /^\/api\/sessions\/[^/]+\/messages$/.test(path)
        ? 5 * 1024 * 1024 : 1024 * 1024
      for await (const chunk of req) {
        size += chunk.length
        if (size > limit) {
          reply(413, 'application/json', '{"error":"Request too large"}')
          return
        }
        chunks.push(chunk)
      }
      const headers = req.headersDistinct
      handle({
        verb: req.method, path,
        port: String(req.socket.localPort), host: headers.host?.join(',') ?? '',
        origin: headers.origin ? headers.origin.join(',') || 'invalid' : '',
        token: req.headers['x-sigh'] ?? req.headers['x-prigh'] ?? '',
        body: Buffer.concat(chunks).toString('latin1'), reply
      })
    } catch (error) {
      console.error(error)
      if (!res.headersSent) reply(500, 'application/json', '{"error":"Server error"}')
    }
  })
  const port = process.env.PORT ?? '7790'
  if (!/^\d+$/.test(port)) throw Error('Invalid PORT')
  server.listen(Number(port), '127.0.0.1', () =>
    console.log('Listening on http://127.0.0.1:' + server.address().port))
}
