import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'prigh-resume-'))
  const requests = []
  let fail = false
  const provider = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    const {messages} = JSON.parse(body)
    requests.push(messages.filter(m => m.role !== 'system').map(m => m.content))
    if (fail) return res.writeHead(400).end()
    const content = String(messages.at(-1).content).startsWith('Summarise this conversation') ? 'recap' : 'réponse'
    res.end(JSON.stringify({choices:[{message:{role:'assistant', content}}]}))
  })
  t.after(() => {
    provider.close()
    rmSync(home, {recursive:true, force:true})
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const run = (args, input = '') => {
    const result = promisify(execFile)('./prigh', args, {timeout:15000, env:{
      PATH:process.env.PATH, PRIGH_HOME:home, PRIGH_WORKSPACE:home, OPENAI_API_KEY:'test',
      OPENAI_BASE_URL:'http://127.0.0.1:' + provider.address().port + '/v1'
    }})
    result.child.stdin.end(input)
    return result
  }
  return {home, run, requests, setFailure(value) { fail = value }}
}

const chat = ['--resume', 'case_1-A']

test('resume is opt-in, private and scoped by workspace and name', async t => {
  const {home, run, requests} = await fixture(t)
  const root = join(home, 'terminal')
  await run(['unsaved'])
  assert.equal(existsSync(root), false)
  await run([...chat, 'café'])
  const dir = join(root, readdirSync(root)[0])
  const file = join(dir, 'case_1-A.json')
  for (const path of [root, dir, file]) assert.equal(statSync(path).mode & 0o077, 0)
  const original = statSync(file).ino
  const other = join(home, 'other')
  mkdirSync(other)
  await run(['--cwd', other, ...chat, 'elsewhere'])
  await run(['--resume', 'other', 'different'])
  await run(['temporary'])
  await run(chat, 'continue\n/quit\n')
  assert.deepEqual(requests, [['unsaved'], ['café'], ['elsewhere'], ['different'], ['temporary'],
    ['café', 'réponse', 'continue']])
  assert.notEqual(statSync(file).ino, original)
  assert.deepEqual(readdirSync(dir).sort(), ['case_1-A.json', 'other.json'])
})

test('image turns survive a restart after the source file is removed', async t => {
  const {home, run, requests} = await fixture(t)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const file = join(home, 'sample.png')
  writeFileSync(file, Buffer.from(png, 'base64'))
  await run([...chat, '--image', file, 'describe'])
  rmSync(file)
  await run([...chat, 'continue'])
  assert.equal(requests[0][0][1].image_url.url, 'data:image/png;base64,' + png)
  assert.deepEqual(requests[1], [requests[0][0], 'réponse', 'continue'])
})

test('only successful turns and compactions replace saved history, /new clears it', async t => {
  const {run, requests, setFailure} = await fixture(t)
  await run(chat, 'first\n/quit\n')
  setFailure(true)
  await assert.rejects(run([...chat, 'failed']))
  const result = await run(chat, '/compact\n/quit\n')
  assert.match(result.stderr, /Compaction failed/)
  setFailure(false)
  await run(chat, '/compact\n/quit\n')
  assert.deepEqual(requests.at(-1).slice(0, -1), ['first', 'réponse'])
  await run([...chat, 'next'])
  assert.deepEqual(requests.at(-1), ['Summarise our previous conversation.', 'recap', 'next'])
  await run(chat, '/new\n/quit\n')
  await run([...chat, 'fresh'])
  assert.deepEqual(requests.at(-1), ['fresh'])
})

test('invalid names and damaged chats fail before contacting the provider', async t => {
  const {home, run, requests} = await fixture(t)
  for (const key of ['../escape', 'a/b', '.', 'x'.repeat(65)]) {
    await assert.rejects(run(['--resume', key, 'hello']), /Invalid resume name/)
  }
  const root = join(home, 'terminal')
  assert.equal(existsSync(root), false)
  await run(chat, '/new\n/quit\n')
  const file = join(root, readdirSync(root)[0], 'case_1-A.json')
  for (const data of ['{', '[{"role":"user","content":"pending"}]']) {
    writeFileSync(file, data)
    await assert.rejects(run([...chat, 'hello']), /Invalid saved chat/)
    assert.equal(readFileSync(file, 'utf8'), data)
  }
  assert.deepEqual(requests, [])
})
