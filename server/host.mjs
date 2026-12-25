import { isUtf8 } from 'node:buffer'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = join(process.env.PRIGH_HOME || join(homedir(), '.prigh-stag'), 'sessions')
const dist = resolve(process.argv[1], '..')
const bytes = s => Buffer.from(s, 'latin1')
const file = id => join(root, id + '.json')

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

export function runAgent(input, done) {
  const cwd = resolve(process.env.PRIGH_WORKSPACE || process.cwd())
  const child = execFile(process.execPath, [join(dist, 'agent.mjs')], {
    cwd, env: { ...process.env, PRIGH_WORKSPACE: cwd },
    encoding: 'latin1', maxBuffer: 16 * 1024 * 1024
  }, (error, output) => {
    done(!error && isUtf8(bytes(output)), output.replace(/\r?\n$/, ''))
  })
  child.stdin.on('error', () => child.kill())
  child.stdin.end(bytes(input + '\n'))
  return { cancel: () => { child.kill('SIGKILL') } }
}

export function serve(handle) {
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
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1024 * 1024) {
          reply(413, 'application/json', '{"error":"Request too large"}')
          return
        }
        chunks.push(chunk)
      }
      const headers = req.headersDistinct
      handle({
        verb: req.method, path: req.url.split('?')[0],
        port: String(req.socket.localPort), host: headers.host?.join(',') ?? '',
        origin: headers.origin ? headers.origin.join(',') || 'invalid' : '',
        token: req.headers['x-prigh'] ?? '',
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
