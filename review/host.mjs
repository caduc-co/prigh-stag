import { spawnSync } from 'node:child_process'

export function reviewGit(args, quiet) {
  const result = spawnSync('git', [
    '--no-optional-locks', '--no-pager', ...args.$buf.slice(0, args.$len)
  ], {
    cwd: process.env.PRIGH_WORKSPACE || process.cwd(),
    stdio: quiet ? 'ignore' : ['ignore', 'inherit', 'inherit']
  })
  if (result.error && !quiet) console.error(result.error.message)
  return BigInt(result.status ?? 1)
}
