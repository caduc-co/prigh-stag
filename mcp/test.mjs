import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const tool = name => ({name, description: 'café', inputSchema: {type: 'object'}})

async function server() {
  assert.equal(process.env.UNRELATED, undefined)
  assert.equal(process.env.PRIGH_MCP_CONFIG, undefined)
  let stage = 0
  for await (const line of createInterface({input: process.stdin})) {
    const {jsonrpc, id, method, params} = JSON.parse(line)
    assert.equal(jsonrpc, '2.0')
    const send = body => console.log(JSON.stringify({jsonrpc, ...body}))
    const reply = result => send({id, result})
    if (stage++ === 0) {
      assert.equal(method, 'initialize')
      assert.ok(params.clientInfo.name)
      send({method: 'notifications/message', params: {}})
      reply({protocolVersion: params.protocolVersion, capabilities: {tools: {}},
        serverInfo: {name: 'mock', version: '1'}})
    } else if (stage === 2) {
      assert.equal(method, 'notifications/initialized')
      assert.equal(id, undefined)
    } else if (method === 'tools/list') {
      if (stage === 3) reply({tools: [tool('echo')], nextCursor: 'next'})
      else {
        assert.equal(params.cursor, 'next')
        reply({tools: [tool('other')]})
      }
    } else {
      assert.equal(method, 'tools/call')
      if (params.name === 'rpc') send({id, error: {code: -32602, message: 'bad params'}})
      else if (params.name === 'error') reply({isError: true, content: []})
      else if (params.name === 'invalid') reply({})
      else if (params.name === 'wrong-id') send({id: id + 1, result: {content: []}})
      else if (params.name === 'stop') process.exit(0)
      else {
        assert.equal(params.name, 'echo')
        reply({content: [{type: 'text', text: process.env.PREFIX + params.arguments.value}]})
      }
    }
  }
}

function test(dir) {
  const file = join(dir, 'config.json')
  const spec = {command: process.execPath, args: [import.meta.filename, 'server'], env: {PREFIX: '✓'}}
  const configure = mcpServers => writeFileSync(file, JSON.stringify({mcpServers}))
  function run(args, input = '', config = file, success = true) {
    const {status, stdout, stderr, error} = spawnSync(process.execPath,
      [join(import.meta.dirname, '../dist/mcp.mjs'), ...args], {
        input, encoding: 'utf8', timeout: 10000,
        env: {PATH: process.env.PATH, PRIGH_MCP_CONFIG: config, UNRELATED: 'hidden'}
      })
    assert.ifError(error)
    if (success) {
      assert.equal(status, 0, stderr)
      return JSON.parse(stdout)
    }
    assert.equal(status, 1)
    assert.equal(stdout, '')
    assert.ok(stderr)
    return stderr
  }
  configure({a: spec, b: spec})
  assert.deepEqual(run(['list']), ['a', 'b'].flatMap(alias =>
    ['echo', 'other'].map(name => ({alias, ...tool(name)}))))
  assert.deepEqual(run(['call', 'b', 'echo'], '{\n"value":"🌊"\n}'),
    {content: [{type: 'text', text: '✓🌊'}]})
  const reject = (name, input = '{}', alias = 'a') => run(['call', alias, name], input, file, false)
  assert.match(reject('rpc'), /bad params/)
  assert.match(reject('error'), /isError/)
  reject('stop')
  assert.match(reject('invalid'), /Invalid MCP tool result/)
  assert.match(reject('wrong-id'), /Unexpected MCP response id/)
  reject('echo', '[]')
  reject('echo', '{}', 'missing')
  for (const path of ['', 'relative']) run(['list'], '', path, false)
  configure({bad: {...spec, args: [1]}})
  run(['list'], '', file, false)
  configure({})
  assert.deepEqual(run(['list']), [])
}

async function httpTest(dir) {
  const file = join(dir, 'http.json')
  const secret = 'private-token'
  const seen = []
  const mock = createServer(async (req, res) => {
    const {headers} = req
    assert.equal(headers.authorization, 'Bearer ' + secret)
    assert.equal(headers['x-extra'], 'custom')
    assert.match(headers.accept, /application\/json/)
    assert.match(headers.accept, /text\/event-stream/)
    let raw = ''
    for await (const part of req) raw += part
    const {method, id, params} = raw ? JSON.parse(raw) : {method: req.method}
    const stateless = req.url === '/stateless'
    seen.push(method)
    if (method === 'initialize') {
      assert.equal(headers['mcp-session-id'], undefined)
      if (req.url.startsWith('/redirect')) return res.writeHead(307, {Location: '/target'}).end()
      if (req.url.startsWith('/error')) return res.writeHead(401).end(secret)
      if (req.url.startsWith('/stream')) return res.writeHead(200, {'Content-Type':'text/event-stream'}).end(secret)
      if (!stateless) res.setHeader('Mcp-Session-Id', secret)
    } else {
      assert.equal(headers['mcp-session-id'], stateless ? undefined : secret)
      assert.equal(headers['mcp-protocol-version'], '2025-03-26')
    }
    if (method === 'DELETE') return res.writeHead(405).end()
    if (method === 'notifications/initialized') return res.writeHead(202).end()
    const result = method === 'initialize' ? {protocolVersion:'2025-03-26'}
      : method === 'tools/list' ? (params.cursor ? {tools:[]} : {tools:[tool('echo')], nextCursor:'page'})
      : {content:[{type:'text', text:params.arguments.value}]}
    const error = req.url.startsWith('/rpc') ? {code:-1, message:secret} : undefined
    if (req.url.startsWith('/sse')) {
      res.writeHead(200, {'Content-Type':'Text/Event-Stream; charset=utf-8'})
      res.write('\uFEFF: heartbeat\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\n')
      res.write('data: {"jsonrpc":"2.0","id":999,"result":{}}\n\n')
      if (req.url.startsWith('/sse-timeout')) return
      if (req.url.startsWith('/sse-reset')) {
        await delay(10)
        return res.destroy()
      }
      const reply = req.url.startsWith('/sse-error') ? {error:{code:-1, message:secret}} : {result}
      const data = Buffer.from(JSON.stringify(reply).slice(1) + '\r\n')
      res.write('id: event1\r\nevent: message\r\nda')
      await delay(5)
      res.write('ta: {"jsonrpc":"2.0","id":' + id + ',\r')
      await delay(5)
      res.write('\ndata:')
      const split = Math.max(1, data.indexOf('🌊') + 2)
      res.write(data.subarray(0, split))
      await delay(5)
      res.write(data.subarray(split))
      if (req.url.startsWith('/sse-truncated')) return res.end()
      res.write('\r\n') // Leave the stream open until the client cancels.
      return
    }
    res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'})
    res.end(JSON.stringify({jsonrpc:'2.0', id, result, error}))
  })
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + mock.address().port
  const headers = {Authorization:'Bearer ' + secret, 'X-Extra':'custom'}
  async function run(url, args = ['list'], bad = false, custom = headers) {
    seen.length = 0
    writeFileSync(file, JSON.stringify({mcpServers:{web:{type:'http', url, headers:custom}}}))
    const {error, stdout, stderr} = await new Promise(resolve => {
      // Shorten the fetch deadline only in the timeout test's child process.
      const flags = url.includes('/sse-timeout')
        ? ['--import', 'data:text/javascript,const timeout=AbortSignal.timeout;AbortSignal.timeout=()=>timeout(500)']
        : []
      const child = execFile(process.execPath, [...flags, join(import.meta.dirname, '../dist/mcp.mjs'), ...args],
        {env:{PRIGH_MCP_CONFIG:file}, timeout:10000},
        (error, stdout, stderr) => resolve({error, stdout, stderr}))
      child.stdin.end('{"value":"🌊"}')
    })
    assert.ok(!stderr.includes(secret))
    if (bad) {
      assert.equal(error?.code, 1, stderr)
      assert.equal(stdout, '')
      return stderr
    }
    assert.ifError(error)
    return JSON.parse(stdout)
  }
  try {
    const init = ['initialize','notifications/initialized']
    assert.deepEqual(await run(base), [{alias:'web', ...tool('echo')}])
    assert.deepEqual(seen, [...init,'tools/list','tools/list','DELETE'])
    assert.deepEqual(await run(base, ['call','web','echo']), {content:[{type:'text', text:'🌊'}]})
    assert.deepEqual(seen, [...init,'tools/call','DELETE'])
    assert.deepEqual(await run(base + '/stateless'), [{alias:'web', ...tool('echo')}])
    assert.deepEqual(seen, [...init,'tools/list','tools/list'])
    assert.deepEqual(await run(base + '/sse'), [{alias:'web', ...tool('echo')}])
    assert.deepEqual(seen, [...init,'tools/list','tools/list','DELETE'])
    assert.deepEqual(await run(base + '/sse', ['call','web','echo']), {content:[{type:'text', text:'🌊'}]})
    assert.deepEqual(seen, [...init,'tools/call','DELETE'])
    for (const [path, message] of [['truncated','Missing MCP HTTP response'], ['error','MCP HTTP RPC error'],
                                   ['reset','MCP HTTP request failed'], ['timeout','MCP HTTP request failed']]) {
      const stderr = await run(base + '/sse-' + path + '?' + secret, ['list'], true)
      assert.equal(stderr.trim(), message)
      assert.deepEqual(seen, ['initialize'])
    }
    for (const path of ['redirect','error','stream','rpc']) {
      await run(base + '/' + path + '?' + secret, ['list'], true)
      assert.deepEqual(seen, ['initialize'])
    }
    for (const url of ['http://example.invalid', 'file:///tmp', base.replace('://', '://' + secret + '@')])
      await run(url, ['list'], true)
    for (const bad of [{Host:secret}, {'X-Key':secret+'\r\n'}, {Authorization:1}])
      await run(base, ['list'], true, bad)
  } finally { mock.close() }
}

if (process.argv[2] === 'server') await server()
else {
  const dir = mkdtempSync(join(tmpdir(), 'prigh-mcp-'))
  try { test(dir); await httpTest(dir); console.log("MCP tests passed") } finally { rmSync(dir, {recursive: true, force: true}) }
}
