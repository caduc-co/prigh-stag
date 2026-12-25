import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn} from 'node:child_process'

async function run(t, provider, respond, stream = true) {
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) raw += chunk
    requests.push(JSON.parse(raw))
    respond(res, requests.length)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const prefix = provider === 'responses' ? 'OPENAI' : provider.toUpperCase()
  const child = spawn(process.execPath, ['dist/agent.mjs'], {
    stdio: ['pipe', 'pipe', 'pipe', stream ? 'pipe' : 'ignore'],
    timeout: 10000,
    env: {PATH: process.env.PATH, PRIGH_PROVIDER: provider, PRIGH_STREAM: stream ? '1' : '0',
      [prefix + '_API_KEY']: 'test-only',
      [prefix + '_BASE_URL']: 'http://127.0.0.1:' + server.address().port}
  })
  t.after(() => {
    child.kill()
    server.close()
    server.closeAllConnections()
  })
  let stdout = '', stderr = '', preview = ''
  child.stdout.setEncoding('utf8').on('data', s => { stdout += s })
  child.stderr.setEncoding('utf8').on('data', s => { stderr += s })
  child.stdio[3]?.setEncoding('utf8').on('data', s => {
    preview += s
    if (preview.includes('\n')) respond.resume?.()
  })
  child.stdin.end(JSON.stringify([{role: 'user', content: 'read'}]) + '\n')
  const [code] = await once(child, 'close')
  return {requests, code, stdout, stderr, preview}
}

const data = obj => 'data: ' + JSON.stringify(obj) + '\r\n\r\n'
test('Responses only executes completed tool calls and previews text before completion', async t => {
  const done = output => data({type:'response.completed', response:{status:'completed', output}})
  function respond(res, round) {
    res.writeHead(200, {'Content-Type':'text/event-stream'})
    if (round === 1) {
      res.write(data({type:'response.function_call_arguments.delta', delta:'{"path":'}))
      return res.end(done([{type:'function_call', name:'read', call_id:'a1',
        arguments:JSON.stringify({path:'agent/stag'})}]))
    }
    respond.resume = () => res.end(done([{type:'message', role:'assistant',
      content:[{type:'output_text',text:'Hello λ'}]}]))
    res.write(data({type:'response.output_text.delta',delta:'Hello λ'}))
  }
  const result = await run(t,'responses',respond)
  assert.equal(result.code,0,result.stderr)
  assert.equal(result.stdout,'Hello λ\n')
  assert.deepEqual(JSON.parse(result.preview),{delta:'Hello λ'})
  assert.equal(result.requests.length,2)
  assert.ok(result.requests.every(r => r.stream === true))
  const output = result.requests[1].input.at(-1)
  assert.equal(output.call_id,'a1')
  assert.match(output.output,/executable/)
})

for (const end of ['response.failed','response.incomplete','[DONE]']) {
  test('Responses discards partial calls on ' + end, async t => {
    const result = await run(t,'responses',res => {
      res.writeHead(200, {'Content-Type':'text/event-stream'})
      res.write(data({type:'response.output_item.done',item:{type:'function_call',name:'read'}}))
      res.end(end === '[DONE]' ? 'data: [DONE]\n\n' : data({type:end}))
    })
    assert.equal(result.code,1)
    assert.equal(result.stdout,'')
    assert.equal(result.requests.length,1)
  })
}

const choice = delta => data({choices: [{index: 0, delta}]})
const start = content_block => data({type: 'content_block_start', index: 0, content_block})
const delta = delta => data({type: 'content_block_delta', index: 0, delta})
const stop = data({type: 'content_block_stop', index: 0}) + data({type: 'message_stop'})

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' streams a fragmented tool call and previews before completion', async t => {
    const claude = provider === 'anthropic'
    function respond(res, round) {
      res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8'})
      res.write(': ping\r\n\r\n')
      if (round === 1) {
        const first = '{"path":'
        const last = '"agent/stag"}'
        return res.end(claude
          ? start({type: 'tool_use', id: 'a1', name: 'read', input: {}})
            + delta({type: 'input_json_delta', partial_json: first})
            + delta({type: 'input_json_delta', partial_json: last}) + stop
          : choice({tool_calls: [{index: 0, id: 'a', function: {name: 're', arguments: first}}]})
            + choice({tool_calls: [{index: 0, id: '1', function: {name: 'ad', arguments: last}}]})
            + 'data: [DONE]\n\n')
      }
      const text = s => claude ? delta({type: 'text_delta', text: s}) : choice({content: s})
      if (claude) res.write(start({type: 'text', text: ''}))
      const bytes = Buffer.from(text('λ\n'))
      const split = bytes.indexOf('λ') + 1
      res.write(bytes.subarray(0, split))
      setImmediate(() => res.write(bytes.subarray(split)))
      respond.resume = () => {
        delete respond.resume
        res.end(text('done') + (claude ? stop : 'data: [DONE]\n\n'))
      }
    }
    const {code, stderr, stdout, preview, requests} = await run(t, provider, respond)
    assert.equal(code, 0, stderr)
    assert.equal(requests.length, 2)
    for (const body of requests) assert.equal(body.stream, true)
    const result = requests[1].messages.at(-1)
    assert.equal(claude ? result.content[0].tool_use_id : result.tool_call_id, 'a1')
    assert.match(claude ? result.content[0].content : result.content, /executable/)
    assert.ok(preview.endsWith('\n'))
    assert.deepEqual(preview.trimEnd().split('\n').map(JSON.parse), [{delta: 'λ\n'}, {delta: 'done'}])
    assert.equal(stdout, 'λ\ndone\n')
  })
}

for (const stream of [true, false]) {
  test(stream ? 'JSON fallback' : 'nonstreaming request', async t => {
    const result = await run(t, 'openai', res => {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({choices: [{message: {content: 'hello'}}]}))
    }, stream)
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.requests[0].stream, stream || undefined)
    assert.equal(result.stdout, 'hello\n')
    assert.equal(result.preview, '')
  })
}

test('OpenAI keeps interleaved tool arguments separate', async t => {
  const result = await run(t, 'openai', (res, round) => {
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    if (round === 1) {
      res.write(choice({tool_calls: [0, 1].map(index => ({
        index, id: String(index), function: {name: 'read', arguments: '{"path":"agent/'}
      }))}))
      for (const index of [1, 0]) {
        const file = index ? 'main.stag' : 'stag'
        res.write(choice({tool_calls: [{index, function: {arguments: file + '"}'}}]}))
      }
    } else {
      res.write(choice({content: 'done'}))
    }
    res.end('data: [DONE]\n\n')
  })
  assert.equal(result.code, 0, result.stderr)
  const messages = result.requests[1].messages
  assert.deepEqual(messages.slice(-2).map(m => m.tool_call_id), ['0', '1'])
  const calls = messages.at(-3).tool_calls
  assert.deepEqual(calls.map(c => JSON.parse(c.function.arguments).path), ['agent/stag', 'agent/main.stag'])
})

test('Anthropic error after a preview fails without printing a reply', async t => {
  const result = await run(t, 'anthropic', res => {
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    res.end(start({type: 'text', text: 'partial'}) + data({type: 'error', error: {type: 'overloaded_error'}}))
  })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Provider stream error/)
  assert.equal(result.stdout, '')
})

test('truncated stream fails without a final answer', async t => {
  const result = await run(t, 'openai', res => {
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    res.end(choice({content: 'partial'}))
  })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /Incomplete provider stream/)
  assert.equal(result.stdout, '')
})
