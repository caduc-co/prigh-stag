import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const text = s => Buffer.from(s, 'latin1').toString()
const result = (ok, message) => ({
  $tag: ok ? 'Ok' : 'Error', _0: Buffer.from(message).toString('latin1')
})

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

export function runBundle(executable, args, overrides, timeout, maxBuffer, input) {
  const strings = array => array.$buf.slice(0, array.$len).map(text)
  const path = fileURLToPath(new URL('../dist/' + executable + '.mjs', import.meta.url))
  const env = {...process.env}
  for (const assignment of strings(overrides)) {
    const separator = assignment.indexOf('=')
    env[assignment.slice(0, separator)] = assignment.slice(separator + 1)
  }
  const child = spawnSync(process.execPath, [path, ...strings(args)], {
    env, input: Buffer.from(input + '\n', 'latin1'), encoding: 'utf8',
    maxBuffer: Number(maxBuffer), timeout: Number(timeout)
  })
  if (child.status !== 0)
    return result(false, executable + ' failed' + (child.error ? ': ' + child.error.code : ''))
  return result(true, child.stdout.trimEnd())
}
