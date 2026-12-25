import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  console.log('MCP tests passed')
}

if (process.argv[2] === 'server') await server()
else {
  const dir = mkdtempSync(join(tmpdir(), 'prigh-mcp-'))
  try { test(dir) } finally { rmSync(dir, {recursive: true, force: true}) }
}
