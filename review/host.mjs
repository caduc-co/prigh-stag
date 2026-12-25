import { spawnSync } from 'node:child_process'

import * as fs from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isUtf8 } from 'node:buffer'

const cwd = process.env.PRIGH_WORKSPACE || process.cwd()
const encode = text => Buffer.from(text).toString('latin1')
const decode = bytes => Buffer.from(bytes, 'latin1').toString()

export function reviewCapture(args) {
  const { status, stdout } = spawnSync('git', args.$buf.slice(0, args.$len), { cwd })
  return status === 0 && isUtf8(stdout) ? stdout.toString('latin1').replace(/\n$/, '') : ''
}

export const reviewHash = bytes => createHash('sha256').update(bytes, 'latin1').digest('hex')
export const reviewId = () => randomUUID()

export function reviewRelative(root, path) {
  return encode(relative(decode(root), resolve(fs.realpathSync(cwd), decode(path))))
}

// Prefix successful reads to distinguish empty files from unavailable ones.
export function reviewRead(root, path) {
  try {
    const base = decode(root)
    const name = resolve(base, decode(path))
    const rel = relative(base, fs.realpathSync(name))
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('../')) return ''
    if (!fs.statSync(name).isFile()) return ''
    const bytes = fs.readFileSync(name)
    return isUtf8(bytes) && !bytes.includes(0) ? '+' + bytes.toString('latin1') : ''
  } catch {
    return ''
  }
}

let file, temp
function cleanup() {
  try { fs.unlinkSync(temp) } catch {}
}

export function reviewLoad(key, edit) {
  const dir = join(process.env.PRIGH_HOME || join(homedir(), '.prigh-stag'), 'review')
  file = join(dir, key + '.json')
  temp = file + '.tmp'
  if (edit) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.closeSync(fs.openSync(temp, 'wx', 0o600))
    process.once('exit', cleanup)
  }
  try {
    return fs.readFileSync(file, 'latin1')
  } catch (err) {
    if (err.code === 'ENOENT') return '[]'
    throw err
  }
}

export function reviewSave(data) {
  fs.writeFileSync(temp, data, 'latin1')
  fs.renameSync(temp, file)
  process.off('exit', cleanup)
}

export function reviewGit(args, quiet) {
  const result = spawnSync('git', [
    '--no-optional-locks', '--no-pager', ...args.$buf.slice(0, args.$len)
  ], {
    cwd,
    stdio: quiet ? 'ignore' : ['ignore', 'inherit', 'inherit']
  })
  if (result.error && !quiet) console.error(result.error.message)
  return BigInt(result.status ?? 1)
}
