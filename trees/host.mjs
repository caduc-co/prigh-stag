import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

const cwd = process.env.PRIGH_WORKSPACE || process.cwd()
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (key.startsWith('GIT_') && !['GIT_CONFIG_NOSYSTEM', 'GIT_CEILING_DIRECTORIES'].includes(key)) delete env[key]
}
const decode = bytes => Buffer.from(bytes, 'latin1').toString()

export function treesGit(args, quiet) {
  const result = spawnSync('git', ['--no-pager', ...args.$buf.slice(0, args.$len).map(decode)], {
    cwd, env, stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit']
  })
  if (result.error) console.error(result.error.message)
  return BigInt(result.status ?? 128)
}

export function treesDestination(slug) {
  try {
    const root = resolve(process.env.PRIGH_HOME || resolve(homedir(), '.prigh-stag'), 'worktrees')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!lstatSync(root).isDirectory()) return ''
    const name = Array.from(decode(slug)).slice(0, 48).join('') + '-' + randomUUID()
    return Buffer.from(resolve(root, name)).toString('latin1')
  } catch (error) {
    console.error(error.message)
    return ''
  }
}
