import * as fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isUtf8 } from 'node:buffer'

const dir = join(process.env.PRIGH_HOME || join(homedir(), '.prigh-stag'), 'memory')
const file = join(dir, 'notes.json')
const temp = file + '.tmp'
let fd

function cleanup() {
  try { fs.unlinkSync(temp) } catch {}
}

// The exclusive staging file also serialises read-modify-write operations.
export function memoryRead(edit) {
  let input
  try {
    if (edit) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const parent = fs.lstatSync(dir)
    if (!parent.isDirectory() || parent.uid !== process.getuid()) return 'error'
    if (edit) {
      fs.chmodSync(dir, 0o700)
      fd = fs.openSync(temp, 'wx', 0o600)
      process.once('exit', cleanup)
    }
    input = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const stat = fs.fstatSync(input)
    if (!stat.isFile() || stat.size > 65536 || !stat.size) return 'error'
    const bytes = fs.readFileSync(input)
    return isUtf8(bytes) ? bytes.toString('latin1') : 'error'
  } catch (e) {
    if (e.code === 'EEXIST') return 'busy'
    return e.code === 'ENOENT' && (!edit || fd !== undefined) ? '' : 'error'
  } finally {
    if (input !== undefined) fs.closeSync(input)
  }
}

export function memorySave(data) {
  try {
    fs.writeFileSync(fd, Buffer.from(data, 'latin1'))
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fs.renameSync(temp, file)
    process.off('exit', cleanup)
    return true
  } catch {
    return false
  }
}
