import { validateHeaderName, validateHeaderValue } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'

// Stag strings carry UTF-8 bytes in Latin-1 code units.
const bytes = s => Buffer.from(s).toString('latin1')
const text = s => Buffer.from(s, 'latin1').toString()
const read = path => new TextDecoder('utf8', {fatal: true}).decode(readFileSync(path))
function fail(message) {
  console.error(message)
  process.exit(1)
}

export const mcpArgs = () => bytes(JSON.stringify(process.argv.slice(2)))
export const mcpInput = () => bytes(read(0))
export function mcpConfig() {
  const file = process.env.PRIGH_MCP_CONFIG
  if (!file || !isAbsolute(file)) fail('Set PRIGH_MCP_CONFIG to an absolute file path')
  try { return bytes(read(file)) }
  catch { fail('Cannot read PRIGH_MCP_CONFIG') }
}

export function mcpCheckHttp(rawUrl, rawHeaders) {
  try {
    const url = new URL(text(rawUrl))
    const local = ['localhost', '[::1]'].includes(url.hostname) ||
      /^127(?:\.\d+){3}$/.test(url.hostname)
    if (url.username || url.password || url.href.includes('#') ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) {
      fail('Expected HTTPS or loopback HTTP MCP URL without credentials or fragment')
    }
    const reserved = new Set(['host', 'connection', 'transfer-encoding', 'content-length',
      'accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version'])
    for (const [name, value] of Object.entries(JSON.parse(text(rawHeaders)))) {
      validateHeaderName(name)
      validateHeaderValue(name, value)
      const key = name.toLowerCase()
      if (reserved.has(key)) fail('Duplicate or reserved MCP header')
      reserved.add(key)
    }
  } catch { fail('Invalid MCP URL or headers') }
}

// Never surface fetch exceptions, endpoint URLs or HTTP error bodies.
export function mcpHttp(url, rawHeaders, payload, expectReply, line, receive) {
  const closing = payload === ''
  async function run() {
    const res = await fetch(text(url), {
      method: closing ? 'DELETE' : 'POST',
      headers: JSON.parse(text(rawHeaders)),
      body: closing ? undefined : text(payload),
      redirect: 'error', signal: AbortSignal.timeout(closing ? 3000 : 60000)
    })
    const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    let body = ''
    if (!closing && res.ok && type === 'application/json') body = await res.text()
    else if (expectReply && res.status === 200 && type === 'text/event-stream') {
      const input = Readable.fromWeb(res.body)
      try {
        let first = true
        for await (const part of createInterface({input, crlfDelay: Infinity})) {
          const reply = line(bytes(first ? part.replace(/^\uFEFF/, '') : part))
          first = false
          if (reply) {
            body = text(reply)
            break
          }
        }
      } finally {
        input.destroy()
      }
    } else await res.body?.cancel()
    return bytes(JSON.stringify({status: res.status, body, session: res.headers.get('mcp-session-id')}))
  }
  run().then(receive, () => receive('null'))
}

// The client visits one server at a time.
let active
process.on('exit', () => active?.child.kill('SIGKILL'))

export function mcpOpen(raw, receive) {
  const {command, args = [], env = {}} = JSON.parse(text(raw))
  let child
  try {
    child = spawn(command, args, {
      env: {PATH: process.env.PATH, ...env},
      stdio: ['pipe', 'pipe', 'ignore']
    })
  } catch { fail('Cannot start MCP server') }
  const timer = setTimeout(() => fail('MCP server timed out'), 60000)
  active = {child, timer}
  const stopped = () => {
    if (active?.child === child) fail('MCP server stopped before replying')
  }
  child.on('error', stopped)
  child.stdin.on('error', stopped)
  createInterface({input: child.stdout, crlfDelay: Infinity})
    .on('error', stopped)
    .on('close', stopped)
    .on('line', line => {
      if (active?.child === child) receive(bytes(line))
    })
}

export function mcpSend(line) {
  active.child.stdin.write(text(line) + '\n')
}

export function mcpClose() {
  const {child, timer} = active
  active = undefined
  clearTimeout(timer)
  child.stdin.end()
  const kill = setTimeout(() => child.kill('SIGKILL'), 500)
  child.once('close', () => clearTimeout(kill))
}
