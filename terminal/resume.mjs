import {createHash, randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {isUtf8} from 'node:buffer'

export const resumeName = () => Buffer.from(process.env.PRIGH_RESUME ?? '').toString('latin1')

function withChat(key, action) {
  try {
    const home = process.env.PRIGH_HOME || join(homedir(), '.prigh-stag')
    const workspace = realpathSync(process.env.PRIGH_WORKSPACE || '.')
    const root = join(home, 'terminal')
    const dir = join(root, createHash('sha256').update(workspace).digest('hex'))
    for (const path of [root, dir]) {
      mkdirSync(path, {recursive:true, mode:0o700})
      const stat = lstatSync(path)
      if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
        throw new Error('Expected a private directory')
    }
    return {$tag:'Ok', _0:action(join(dir, key + '.json'))}
  } catch (error) {
    return {$tag:'Error', _0:error.code || error.message}
  }
}

export const readChat = key => withChat(key, file => {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular file')
    const bytes = readFileSync(fd)
    if (!isUtf8(bytes)) throw new Error('Invalid UTF-8')
    return bytes.toString('latin1')
  } finally { closeSync(fd) }
})

export const writeChat = (key, data) => withChat(key, file => {
  const temp = file + '.' + randomUUID()
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, Buffer.from(data, 'latin1')) }
    finally { closeSync(fd) }
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, {force:true})
    throw error
  }
  return ''
})
