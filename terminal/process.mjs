import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

export function review(command) {
  const path = fileURLToPath(new URL('../dist/review.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [path, command], {stdio: 'inherit'})
  if (child.error) console.error(child.error.message)
}

export function runAgent(history) {
  const agent = fileURLToPath(new URL('../dist/agent.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [agent], {
    input: Buffer.from(history + '\n', 'latin1'),
    stdio: ['pipe', 'pipe', 'inherit'],
    maxBuffer: 8 * 1024 * 1024
  })
  if (child.error) console.error(child.error.message)
  return child.status === 0 ? child.stdout.toString('latin1').replace(/\r?\n$/, '') : ''
}

export function displayReply(bytes) {
  const reply = Buffer.from(bytes, 'latin1').toString('utf8')
  console.log(reply.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''))
}
