import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

for (const provider of ['openai', 'anthropic', 'responses']) {
  test(provider + ' counts usage across tool calls and checks before the next request', async t => {
    const calls = []
    let omitUsage = false
    const mock = createServer(async (req, res) => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      calls.push(JSON.parse(raw))
      const tool = calls.length <= 2
      const input = {path: 'README.md'}
      const message = tool
        ? {role: 'assistant', content: null, tool_calls: [{
            id: 'call_' + calls.length, type: 'function',
            function: {name: 'read', arguments: JSON.stringify(input)}
          }]}
        : {role: 'assistant', content: 'done'}
      const content = tool
        ? [{type: 'tool_use', id: 'call_' + calls.length, name: 'read', input}]
        : [{type: 'text', text: 'done'}]
      res.setHeader('Content-Type', 'application/json')
      const usage = omitUsage ? undefined : {input_tokens: 4, output_tokens: 2}
      if (provider === 'responses') {
        const item = tool
          ? {type: 'function_call', call_id: 'call_' + calls.length, name: 'read', arguments: JSON.stringify(input)}
          : {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'done'}]}
        res.end(JSON.stringify({status: 'completed', output: [item], usage}))
      } else if (provider === 'anthropic') {
        res.end(JSON.stringify({content, usage}))
      } else {
        res.end(JSON.stringify({choices: [{message}],
          usage: omitUsage ? undefined : {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6}}))
      }
    })
    t.after(() => mock.close())
    mock.listen(0, '127.0.0.1')
    await once(mock, 'listening')
    const prefix = provider === 'responses' ? 'OPENAI' : provider.toUpperCase()
    function run(options = {}) {
      calls.length = 0
      const child = promisify(execFile)(process.execPath, ['dist/agent.mjs'], {
        timeout: 10000,
        env: {PATH: process.env.PATH, PRIGH_MODE: 'plan', PRIGH_MEMORY: '0',
          PRIGH_WORKSPACE: process.cwd(), PRIGH_PROVIDER: provider,
          [prefix + '_API_KEY']: 'mock',
          [prefix + '_BASE_URL']: 'http://127.0.0.1:' + mock.address().port,
          ...options}
      })
      child.child.stdin.end(JSON.stringify([{role: 'user', content: 'read'}]) + '\n')
      return child
    }

    const disabled = await run()
    assert.equal(disabled.stdout.trim(), 'done')
    assert.doesNotMatch(disabled.stderr, /Usage:/)

    const reportOnly = await run({PRIGH_USAGE: '1', PRIGH_MASK_BYTES: '256'})
    const last = calls[2]
    const results = provider === 'responses'
      ? last.input.filter(x => x.type === 'function_call_output').map(x => [x.call_id, x.output])
      : provider === 'anthropic'
        ? last.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
            .filter(x => x.type === 'tool_result').map(x => [x.tool_use_id, x.content])
        : last.messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content])
    assert.deepEqual(results[0], ['call_1', '[Earlier tool output omitted]'])
    assert.equal(results[1][0], 'call_2')
    assert.match(results[1][1], /Prigh in Stag/)
    assert.match(reportOnly.stderr, /Usage: input=4 output=2 total=6/)

    const reported = await run({PRIGH_USAGE: '1', PRIGH_TOKEN_BUDGET: '13'})
    assert.equal(reported.stdout.trim(), 'done')
    assert.match(reported.stderr, /Usage: input=12 output=6 total=18/)
    assert.equal(calls.length, 3)

    await assert.rejects(run({PRIGH_TOKEN_BUDGET: '12', PRIGH_STREAM: '1'}), err => {
      assert.match(err.stderr, /Token budget exhausted: 12 used, limit 12/)
      assert.doesNotMatch(err.stderr, /Usage:/)
      return true
    })
    assert.equal(calls.length, 2)
    assert.ok(calls.every(call => !call.stream))

    await assert.rejects(run({PRIGH_TOKEN_BUDGET: '0'}), /Token budget exhausted/)
    assert.equal(calls.length, 0)
    for (const value of ['-1', 'oops', '2.5']) {
      await assert.rejects(run({PRIGH_TOKEN_BUDGET: value}), /PRIGH_TOKEN_BUDGET must be/)
      assert.equal(calls.length, 0)
    }

    omitUsage = true
    await assert.rejects(run({PRIGH_TOKEN_BUDGET: '99'}), /Missing provider token usage/)
    assert.equal(calls.length, 1)
    assert.equal((await run({PRIGH_USAGE: '1'})).stdout.trim(), 'done')
  })
}
