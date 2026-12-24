import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

export function http(path, body) {
  const port = process.env.PORT || '7790'
  if (!/^\d{1,5}$/.test(port) || !/^(\/[a-f0-9-]{36}(\/messages)?)?$/.test(path)) return ''
  const args = ['-q', '--noproxy', '*', '-sS', '--max-time', '500']
  if (body) args.push('-H', 'X-Prigh: 1', '-H', 'Content-Type: application/json', '--data-binary', '@-')
  args.push('http://127.0.0.1:' + port + '/api/sessions' + path)
  const child = spawnSync('curl', args, {
    input: Buffer.from(body, 'latin1'), maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit']
  })
  if (child.error) console.error(child.error.message)
  return child.status === 0 ? child.stdout.toString('latin1') : ''
}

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
