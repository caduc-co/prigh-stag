import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'

for (const approved of [false,true]) {
  test('interactive shell request ' + (approved ? 'runs after approval' : 'is denied by default'), async t => {
    const calls = []
    const provider = createServer(async (req,res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      calls.push(JSON.parse(body))
      const message = calls.length > 1 ? {role:'assistant',content:'complete'} :
        {role:'assistant',content:null, tool_calls:[{type:'function',id:'call1',function:{
          name:'bash',arguments:JSON.stringify({command:'printf hello'})}}]}
      res.end(JSON.stringify({choices:[{message}]}))
    })
    t.after(() => provider.close())
    provider.listen(0,'127.0.0.1')
    await once(provider,'listening')
    const child = spawn('script',['-qefc','exec ./prigh','/dev/null'],{
      env:{PATH:process.env.PATH, SHELL:'/bin/sh',PRIGH_SHELL:'1',PRIGH_MODE:'ask',
        OPENAI_API_KEY:'test',OPENAI_BASE_URL:'http://127.0.0.1:'+provider.address().port},
      timeout:12000
    })
    let seen = '', step = 0
    child.stdout.setEncoding('utf8').on('data', chunk => {
      seen += chunk
      if (!step && seen.includes('you ›')) {
        step++
        child.stdin.write('test command\n')
      } else if (step === 1 && seen.includes('Run? [y/N]')) {
        step++
        child.stdin.write(approved ? 'y\n' : '\n')
      } else if (step === 2 && seen.includes('complete')) {
        step++
        child.stdin.write('/quit\n')
      }
    })
    const [code] = await once(child,'close')
    assert.equal(code,0,seen)
    assert.equal(step,3,seen)
    assert.equal(calls.length,2)
    assert.ok(calls[0].tools.some(t => t.function.name === 'bash'))
    assert.equal(calls[1].messages.at(-1).content,approved ? 'Exit 0\nhello' : 'Error: Command denied')
  })
}
