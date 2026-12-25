import * as fs from 'node:fs'
import path from 'node:path'

const text = s => Buffer.from(s, 'latin1').toString()
const bytes = s => Buffer.from(s).toString('latin1')

export const rulesAbsolute = file => path.isAbsolute(text(file))
export const rulesResolve = (root, target) => bytes(path.resolve(text(root), text(target)))

export function rulesRegularSize(file) {
  try {
    const stat = fs.lstatSync(text(file), {bigint:true})
    return stat.isFile() ? stat.size : -1n
  } catch {
    return -1n
  }
}

export function rulesRealpath(file) {
  try {
    return bytes(fs.realpathSync(text(file)))
  } catch {
    return ''
  }
}

export function rulesReadUtf8(file) {
  try {
    const data = fs.readFileSync(text(file))
    new TextDecoder('utf8', {fatal:true}).decode(data)
    return data.toString('latin1')
  } catch {
    return ''
  }
}
