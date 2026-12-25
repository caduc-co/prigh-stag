import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const text = s => Buffer.from(s, 'latin1').toString()
const result = (ok, message) => ({
  $tag: ok ? 'Ok' : 'Error', _0: Buffer.from(message).toString('latin1')
})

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
