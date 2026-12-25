import {spawn, execFileSync} from 'node:child_process'
import {closeSync, constants, writeSync, fstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// read_line blocks the event loop. Redirect both streams to the same file
// and let a separate shell record completion, even for commands using exit.
const children = new Map()
let directory, guard

// Ctrl+C can terminate Node inside read_line without running JS exit hooks.
// A detached reader sees EOF on parent death, even during a blocking read.
function initialise() {
  directory = mkdtempSync(join(tmpdir(), 'prigh-jobs-'))
  guard = spawn('bash', ['-c', `
    mapfile -t groups
    if [[ -d "$1" ]]; then
      for pid in "\${groups[@]}"; do kill -KILL -- "-$pid"; done
      rm -rf -- "$1"
    fi
  `, 'cleanup', directory], {detached: true, stdio: ['pipe', 'ignore', 'ignore']})
  guard.on('error', error => console.error(error.message))
  guard.stdin.on('error', error => console.error(error.message))
}

// Keep only a non-blocking writer. The kernel bounds the queue and delivers
// EOF after buffered data without any Node stream callbacks or drain events.
const inputs = new Map()
function openInput(path) {
  execFileSync('mkfifo', [path])
  let bootstrap, writer
  try {
    bootstrap = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    writer = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK)
    return [openSync(path, 'r'), writer]
  } catch (error) {
    if (writer !== undefined) closeSync(writer)
    throw error
  } finally {
    if (bootstrap !== undefined) closeSync(bootstrap)
    rmSync(path)
  }
}

export function closeJobInput(id) {
  if (!inputs.has(id)) return false
  closeSync(inputs.get(id))
  inputs.delete(id)
  return true
}

export function writeJobInput(id, bytes) {
  if (!inputs.has(id)) return 'closed'
  // Stay within PIPE_BUF so a full pipe rejects the whole line atomically.
  if (bytes.length > (process.platform === 'linux' ? 4096 : 512)) return 'long'
  try {
    writeSync(inputs.get(id), Buffer.from(bytes, 'latin1'))
    return 'ok'
  } catch (error) {
    if (error.code === 'EAGAIN') return 'full'
    closeJobInput(id)
    return 'closed'
  }
}

export function startJob(id, bytes, interactive) {
  let log, reader, writer
  try {
    if (!directory) initialise()
    // Exit callbacks may still be pending when the next command arrives.
    // Reap completed writers even when the user never requests /jobs.
    for (const pending of inputs.keys()) jobStatus(pending)
    const path = join(directory, id)
    log = openSync(path, 'w', 0o600)
    if (interactive) [reader, writer] = openInput(path + '.in')
    const command = Buffer.from(bytes, 'latin1').toString('utf8')
    const child = spawn('bash', ['-c', 'bash -c "$1"; echo "$?" > "$2"', 'job', command, path + '.exit'], {
      cwd: process.env.PRIGH_WORKSPACE || process.cwd(),
      detached: true, stdio: [reader ?? 'ignore', log, log]
    })
    child.on('error', error => console.error(error.message))
    if (!child.pid) return false
    children.set(id, child.pid)
    if (interactive) {
      inputs.set(id, writer)
      child.once('exit', () => {
        if (children.get(id) === child.pid) closeJobInput(id)
      })
      writer = undefined
    }
    guard.stdin.write(child.pid + '\n')
    return true
  } catch (error) {
    console.error(error.message)
    return false
  } finally {
    if (reader !== undefined) closeSync(reader)
    if (writer !== undefined) closeSync(writer)
    if (log !== undefined) closeSync(log)
  }
}

export function jobStatus(id) {
  if (!children.has(id)) return 'killed'
  try {
    const code = readFileSync(join(directory, id + '.exit'), 'ascii').trim()
    if (code) closeJobInput(id)
    return code ? 'exited ' + code : 'running'
  } catch {
    return 'running'
  }
}

export function jobOutput(id) {
  const fd = openSync(join(directory, id), 'r')
  try {
    const size = fstatSync(fd).size
    const buf = Buffer.alloc(Math.min(size, 65536))
    const count = readSync(fd, buf, 0, buf.length, size - buf.length)
    return (size > buf.length ? '[earlier output omitted]\n' : '') + buf.toString('latin1', 0, count)
  } finally {
    closeSync(fd)
  }
}

function killGroup(id) {
  try {
    process.kill(-children.get(id), 'SIGKILL')
    closeJobInput(id)
    children.delete(id)
    return true
  } catch {
    return false
  }
}

export function stopJob(id) {
  return jobStatus(id) === 'running' && killGroup(id)
}

export function closeJobs() {
  if (!directory) return
  // A finished shell may still have descendants in its process group.
  for (const id of children.keys()) killGroup(id)
  for (const id of inputs.keys()) closeJobInput(id)
  children.clear()
  rmSync(directory, {recursive: true, force: true})
  guard.stdin.destroy()
  directory = undefined
}

process.on('exit', closeJobs)
