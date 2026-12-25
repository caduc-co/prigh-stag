import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../dist/forge.mjs', import.meta.url))
const calls = []
let body, status = 200
const server = createServer(async (req, res) => {
  const call = [req.method, req.url, req.headers.authorization]
  req.setEncoding('utf8')
  let data = ''
  for await (const chunk of req) data += chunk
  if (req.method === 'POST') call.push(req.headers['content-type'], data)
  calls.push(call)
  if ([302, 307].includes(status) && req.url !== '/trap') res.setHeader('Location', '/trap')
  res.writeHead(req.url === '/trap' ? 200 : status)
  res.end(body)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const env = { PRIGH_FORGE_URL: url }
const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 5000 })

try {
  const issue = { number: 8, title: 'café 🦘' }
  const pull = { number: 9, pull_request: { url: 'link' } }
  const task = { id: 42, run_number: 7 }
  const tasks = [task, { id: 43, run_number: 7 }, { id: 44, run_number: 8 }]
  for (const kind of ['github', 'forgejo']) {
    const fj = kind === 'forgejo'
    const root = (fj ? '/api/v1' : '') + '/repos/a/b.c/'
    if (fj) env.PRIGH_FORGE_KIND = kind
    env.PRIGH_FORGE_TOKEN = 'mock'
    env.PRIGH_FORGE_URL = url + '/'
    const actions = fj ? 'actions/tasks' : 'actions/runs'
    const runs = { workflow_runs: tasks }
    for (const [args, path, response, expected] of [
      [['issues'], 'issues', [issue, pull], [issue]],
      [['issues', '8'], 'issues/8', issue, issue],
      [['pulls'], 'pulls', [pull], [pull]],
      [['pulls', '9'], 'pulls/9', pull, pull],
      [['runs'], actions, runs, tasks],
      fj ? [['runs', '7'], actions, runs, tasks.slice(0, 2)]
         : [['runs', '42'], actions + '/42', task, task]
    ]) {
      body = JSON.stringify(response)
      const { stdout } = await run(args[0], 'a/b.c', ...args.slice(1))
      assert.deepEqual(JSON.parse(stdout), expected)
      assert.deepEqual(calls.splice(0), [['GET', root + path, fj ? 'token mock' : 'Bearer mock']])
    }

    const title = 'Fix "café" 🦘'
    const description = 'first\nsecond\\line'
    const head = 'alice:feature/test'
    const base = 'main'
    for (const [args, path, payload, response] of [
      [['create-issue', 'a/b.c', title, description], 'issues', { title, body: description }, issue],
      [['create-pull', 'a/b.c', head, base, title, ''], 'pulls', { head, base, title, body: '' }, pull]
    ]) {
      delete env.PRIGH_FORGE_TOKEN
      await assert.rejects(run(...args), /requires PRIGH_FORGE_TOKEN/)
      env.PRIGH_FORGE_TOKEN = ' \t'
      await assert.rejects(run(...args), /requires PRIGH_FORGE_TOKEN/)
      assert.deepEqual(calls, [])
      env.PRIGH_FORGE_TOKEN = 'mock'
      status = 201
      body = JSON.stringify(response)
      assert.deepEqual(JSON.parse((await run(...args)).stdout), response)
      const [call] = calls
      assert.deepEqual(call.slice(0, 4), ['POST', root + path, fj ? 'token mock' : 'Bearer mock', 'application/json'])
      assert.deepEqual(JSON.parse(call[4]), payload)
      assert.equal(calls.splice(0).length, 1)
      for (const [code, reply, error] of [
        [307, '{}', /HTTP 307/], [422, '{}', /HTTP 422/],
        [201, 'bad', /Invalid forge JSON/], [201, '[]', /Expected forge details/]
      ]) {
        status = code
        body = reply
        await assert.rejects(run(...args), error)
        assert.deepEqual(calls.splice(0), [call])
      }
    }
    status = 200
  }
  env.PRIGH_FORGE_URL = url + '/api/v1/'
  status = 302
  await assert.rejects(run('issues', 'o/r'), /HTTP 302/)
  assert.deepEqual(calls.splice(0), [['GET', '/api/v1/repos/o/r/issues', 'token mock']])
  delete env.PRIGH_FORGE_TOKEN
  status = 404
  await assert.rejects(run('issues', 'o/r'), /HTTP 404/)
  assert.equal(calls.pop()[2], undefined)
  status = 200
  body = 'bad'
  await assert.rejects(run('issues', 'o/r'), /Invalid forge JSON/)
  calls.pop()
  for (const args of [['issues', '../r'], ['runs', 'a/b', '0'], ['pulls', 'a/b', '1?'], ['edit', 'a/b'],
    ['create-issue', 'o/r', 'title'], ['create-pull', 'o/r', 'head', 'base', 'title'],
    ['create-issue', '../r', 'title', 'body']]) {
    await assert.rejects(run(...args), /Usage/)
  }
  env.PRIGH_FORGE_URL = 'http://192.0.2.1'
  await assert.rejects(run('runs', 'o/r'), /loopback/)
  delete env.PRIGH_FORGE_URL
  await assert.rejects(run('runs', 'o/r'), /requires PRIGH_FORGE_URL/)
  assert.deepEqual(calls, [])
  console.log('forge tests passed')
} finally {
  server.close()
}
