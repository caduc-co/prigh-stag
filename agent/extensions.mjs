import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const text = s => Buffer.from(s, 'latin1').toString()
const result = (ok, message) => ({
  $tag: ok ? 'Ok' : 'Error', _0: Buffer.from(message).toString('latin1')
})

export function decodedImageSize(uri) {
  const png = uri.startsWith('data:image/png;base64,')
  if (!png && !uri.startsWith('data:image/jpeg;base64,')) return -1n
  const data = uri.slice(uri.indexOf(',') + 1)
  if (data.length > 4194304) return -1n
  const buffer = Buffer.from(data,'base64')
  const magic = png ? '89504e470d0a1a0a' : 'ffd8ff'
  if (buffer.toString('hex',0,magic.length / 2) !== magic ||
      buffer.toString('base64') !== data) return -1n
  return BigInt(buffer.length)
}

export function providerProfiles(file) {
  if (!isAbsolute(text(file))) return ''
  try { return readFileSync(text(file), 'latin1') } catch { return '' }
}

export function validProviderUrl(raw) {
  try {
    const url = new URL(text(raw))
    if (url.username || url.password || url.search || url.hash) return false
    return url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost','127.0.0.1','[::1]'].includes(url.hostname))
  } catch { return false }
}

export function approvedShell(command) {
  // The child is an ordinary user shell. Only pass the basic process environment.
  const env = {}
  for (const key of ['HOME', 'PATH', 'LANG', 'TERM', 'TMPDIR', 'USER'])
    if (process.env[key]) env[key] = process.env[key]
  const child = spawnSync('timeout', ['-k', '2s', '60s', 'bash', '--noprofile', '--norc', '-c', text(command)], {
    cwd: process.env.PRIGH_WORKSPACE || process.cwd(), env, encoding: 'utf8',
    stdio: ['ignore','pipe','pipe'], maxBuffer: 256 * 1024
  })
  if (child.error) return result(false, child.error.message)
  return result(true, 'Exit ' + (child.status ?? child.signal) + '\n' + child.stdout + child.stderr)
}

export function memoryContext() {
  if (process.env.PRIGH_MEMORY === '0') return ''
  const path = fileURLToPath(new URL('../dist/memory.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [path, 'context'], {
    env: process.env, timeout: 5000, maxBuffer: 128 * 1024, stdio: ['ignore', 'pipe', 'ignore']
  })
  return child.status === 0 ? child.stdout.toString('latin1') : ''
}

export function summariseHistory(input) {
  const path = fileURLToPath(new URL('../dist/agent.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [path], {
    env: {...process.env, PRIGH_STREAM:'0', PRIGH_MODE:'chat', PRIGH_INTERACTIVE:'0',
      PRIGH_MEMORY:'0', PRIGH_COMPACT_BYTES:'0'},
    input: Buffer.from(input + '\n', 'latin1'), timeout: 100000, maxBuffer: 256 * 1024
  })
  return child.status === 0 ? child.stdout.toString('latin1') : ''
}

export function runExtension(name, server, tool, input) {
  const delegate = name === 'subagent'
  const executable = delegate ? 'delegate' : 'mcp'
  const argv = delegate ? [] : name === 'mcp_list' ? ['list'] : ['call', text(server), text(tool)]
  const path = fileURLToPath(new URL('../dist/' + executable + '.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [path, ...argv], {
    env: {...process.env, PRIGH_STREAM: '0', PRIGH_INTERACTIVE: '0'},
    input: Buffer.from(input + '\n', 'latin1'), encoding: 'utf8',
    maxBuffer: 1024 * 1024, timeout: delegate ? 300000 : 60000
  })
  if (child.status !== 0)
    return result(false, executable + ' failed' + (child.error ? ': ' + child.error.code : ''))
  return result(true, child.stdout.trimEnd())
}
