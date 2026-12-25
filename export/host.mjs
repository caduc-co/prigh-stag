import { get } from 'node:http'
import { isUtf8 } from 'node:buffer'

export function getSession(path, done) {
  const port = process.env.PORT ?? '7790'
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535)
    return done('Invalid PORT', '')

  const req = get({
    hostname: '127.0.0.1', port: +port, path, agent: false,
    signal: AbortSignal.timeout(15000)
  }, res => {
    if (res.statusCode !== 200) {
      res.destroy()
      return done('Session request failed (HTTP ' + res.statusCode + ')', '')
    }
    const chunks = []
    let size = 0
    res.on('data', chunk => {
      size += chunk.length
      if (size > 64 * 1024 * 1024) {
        res.destroy()
        return done('Session exceeds 64 MiB', '')
      }
      chunks.push(chunk)
    })
    res.on('error', failed)
    res.on('end', () => {
      const bytes = Buffer.concat(chunks)
      if (!isUtf8(bytes)) return done('Invalid session encoding', '')
      done('', bytes.toString('latin1'))
    })
  })
  function failed() { done('Cannot read session from local server', '') }
  req.on('error', failed)
}

export function writeExport(json, bytes) {
  const text = Buffer.from(bytes, 'latin1').toString('utf8')
  process.stdout.on('error', () => { process.exitCode = 1 })
  process.stdout.write((json
    ? text.replace(/[\x7f-\x9f]/g, c => '\\u00' + c.charCodeAt(0).toString(16))
    : text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')) + '\n')
}
