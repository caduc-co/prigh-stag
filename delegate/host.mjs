import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'

// Stag strings represent UTF-8 bytes as Latin-1 code units.
const bytes = s => Buffer.from(s).toString('latin1')
const agent = path.join(path.dirname(process.argv[1]), 'agent.mjs')
const env = { ...process.env, PRIGH_MODE: 'plan', PRIGH_MEMORY: '0', PRIGH_DELEGATE: '0', PRIGH_GOAL: '0',
  PRIGH_ALLOW_EDIT: '0', PRIGH_ALLOW_MCP: '0', PRIGH_INTERACTIVE: '0', PRIGH_STREAM: '0' }
for (const key of Object.keys(env)) {
  if (key.startsWith('PRIGH_MCP')) delete env[key]
}

export async function delegateStart(run) {
  for await (const line of createInterface({ input: process.stdin })) {
    process.stdin.pause()
    run(bytes(line))
    return
  }
  run('')
}

function child(input, index) {
  return new Promise((resolve, reject) => {
    const proc = execFile(process.execPath, [agent], {
      env, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      if (!error) return resolve(bytes(stdout))
      const reason = stderr.trim() || (error.signal === 'SIGKILL' ? 'killed or timed out' : error.message)
      reject(new Error(`Task ${index + 1}: ${reason}`))
    })
    proc.stdin.on('error', reject)
    proc.stdin.end(input + '\n', 'latin1')
  })
}

export async function delegateChildren(inputs, done) {
  try {
    const replies = await Promise.all(inputs.$buf.slice(0, inputs.$len).map(child))
    done({ $buf: replies, $len: replies.length })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
