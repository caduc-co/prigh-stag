import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'

const cli = fileURLToPath(new URL('../dist/export.mjs', import.meta.url))
const id = '0ef54eef-7254-4b46-8879-9562fca0121f'
const session = {
  id, title: 'Hello 🌏\n\n# Heading\n<script>', busy: false,
  messages: [
    {role: 'user', content: 'Hello 🌏\n\n# Heading\n<script>'},
    {role: 'assistant', content: 'café\t\x1b[31m\u009b'}
  ]
}
const requests = []
let status = 200
let body = JSON.stringify(session)
const server = createServer((req, res) => {
  requests.push([req.method, req.url])
  res.writeHead(status, {'Content-Type': 'application/json', Location: '/redirected'})
  res.end(body)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = String(server.address().port)

function run(args, code = 0, PORT = port) {
  return new Promise(resolve => {
    execFile(process.execPath, [cli, ...args], {
      env: {...process.env, PORT}, timeout: 5000
    }, (error, stdout, stderr) => resolve({code: error ? error.code : 0, stdout, stderr}))
  }).then(result => {
    assert.equal(result.code, code, result.stderr)
    if (code) {
      assert.equal(result.stdout, '')
      assert.ok(result.stderr.trim())
      assert.doesNotMatch(result.stderr, /private|\x1b/)
    } else assert.equal(result.stderr, '')
    return result.stdout
  })
}

try {
  for (const args of [[], [''], ['../x'], ['a?b'], ['%2f'], [id, 'xml'], [id, 'json', 'extra']])
    await run(args, 2)
  for (const bad of ['0', '65536', '80@example.org', ''])
    await run([id], 1, bad)
  assert.deepEqual(requests, [])

  const md = await run([id])
  assert.equal(md, '# Session ' + id + '\n\n## User\n\n    Hello 🌏\n    \n    # Heading\n    <script>\n\n## Assistant\n\n    café\t[31m\n')
  assert.equal(await run([id, 'markdown']), md)
  const json = await run([id, 'json'])
  assert.deepEqual(JSON.parse(json), session)
  assert.doesNotMatch(json, /[\x1b\u009b]/)
  assert.deepEqual(requests, Array(3).fill(['GET', '/api/sessions/' + id]))

  body = JSON.stringify({...session, title: 'Renamed\n# example', busy: true})
  assert.ok((await run([id])).includes('*Reply pending*\n\n## Title\n\n    Renamed\n    # example\n'))
  body = JSON.stringify({...session, title: 'New session', messages: []})
  assert.equal(await run([id]), '# Session ' + id + '\n')
  for (body of ['{', 'null', Buffer.from([255]), JSON.stringify({...session, id:'other'}),
    JSON.stringify({...session, messages:[...session.messages, {role:'user'}]})])
    await run([id, 'json'], 1)
  body = 'private\x1b'
  for (status of [404, 500, 302]) await run([id], 1)
  assert.ok(requests.every(([, path]) => path === '/api/sessions/' + id))
} finally {
  server.close()
  await once(server, 'close')
}
await run([id], 1)
console.log('export tests passed')
