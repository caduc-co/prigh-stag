import {isatty} from 'node:tty'
import {isUtf8} from 'node:buffer'
import {spawn, spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

export function http(path, body) {
  const port = process.env.PORT || '7790'
  if (!/^\d{1,5}$/.test(port) || !/^(\/[a-f0-9-]{36}(\/(messages|rename|fork|stop))?)?$/.test(path)) return ''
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

const agent = fileURLToPath(new URL('../dist/agent.mjs', import.meta.url))
const interactive = process.argv.length === 2 && isatty(0) && isatty(2)
const maxBuffer = 8 * 1024 * 1024

export function streaming() {
  return interactive && isatty(1) && process.env.PRIGH_STREAM !== '0'
}

function agentEnv(goal) {
  const env = {...process.env}
  delete env.PRIGH_GOAL
  if (goal) env.PRIGH_GOAL = '1'
  return env
}

export function streamAgent(history, goal, receive, done) {
  const child = spawn(process.execPath, [agent], {
    env: {...agentEnv(goal), PRIGH_INTERACTIVE: '1', PRIGH_STREAM: '1'},
    stdio: ['pipe', 'pipe', 'inherit', 'pipe']
  })
  let failed = false
  const fail = () => {
    failed = true
    child.kill()
  }
  child.on('error', () => { failed = true })
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  const chunks = []
  let size = 0
  child.stdout.on('data', chunk => {
    size += chunk.length
    if (size > maxBuffer) fail()
    else chunks.push(chunk)
  })

  // Bound previews separately and keep draining fd 3 even after the limit.
  let pending = '', remaining = 1024 * 1024
  const preview = child.stdio[3]
  preview.on('error', () => { remaining = 0 })
  preview.setEncoding('latin1').on('data', chunk => {
    if (remaining <= 0) return
    const lines = (pending + chunk.slice(0, remaining)).split('\n')
    remaining -= chunk.length
    pending = lines.pop()
    for (const line of lines) {
      if (isUtf8(Buffer.from(line, 'latin1'))) receive(line)
    }
  })
  child.once('close', code => {
    const bytes = Buffer.concat(chunks)
    done(failed || code !== 0 || !isUtf8(bytes) ? '' : bytes.toString('latin1').replace(/\r?\n$/, ''))
  })
  child.stdin.end(Buffer.from(history + '\n', 'latin1'))
}

export function runAgent(history, compact, goal) {
  if (compact && process.env.PRIGH_FAUX === '1') {
    console.error('Compaction requires a provider.')
    return ''
  }
  const child = spawnSync(process.execPath, [agent], {
    env: {
      ...agentEnv(goal),
      ...(compact ? {PRIGH_MODE: 'chat'} : {}),
      PRIGH_STREAM: '0',
      PRIGH_INTERACTIVE: interactive ? '1' : '0'
    },
    input: Buffer.from(history + '\n', 'latin1'),
    stdio: ['pipe', 'pipe', 'inherit'],
    maxBuffer
  })
  if (child.error) console.error(child.error.message)
  return child.status === 0 ? child.stdout.toString('latin1').replace(/\r?\n$/, '') : ''
}

export function writeDelta(bytes) {
  const reply = Buffer.from(bytes, 'latin1').toString('utf8')
  process.stdout.write(reply.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''))
}

export function displayReply(bytes) {
  writeDelta(bytes + '\n')
}
