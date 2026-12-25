import * as fs from 'node:fs'
import path from 'node:path'

export function agentRules(target) {
  const file = process.env.PRIGH_RULES
  if (!file) return '{}'
  try {
    if (!path.isAbsolute(file)) return ''
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return ''
    const root = fs.realpathSync(process.env.PRIGH_WORKSPACE || '.')
    if (path.resolve(root, Buffer.from(target, 'latin1').toString()) === fs.realpathSync(file))
      return ''
    const data = fs.readFileSync(file)
    new TextDecoder('utf8', {fatal:true}).decode(data)
    return data.toString('latin1')
  } catch {
    return ''
  }
}
