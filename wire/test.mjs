import test from 'node:test'
import assert from 'node:assert/strict'
import {stringPool} from './host.mjs'

test('large strings rejoin their own parse without changing JSON structure', () => {
  const data = 'a'.repeat(4 * 1024 * 1024)
  const record = {a:[data,data],b:'"'+data+'"',c:'x\ny',d:'λ'}
  const raw = Buffer.from(JSON.stringify(record)).toString('latin1')
  const pool = stringPool()
  const spaced = '["first",' + ' '.repeat(8192) + '"second"]'
  assert.equal(pool.pack(spaced), spaced)
  assert.equal(pool.pack('{"' + data + '":1}'), '{"' + data + '":1}')
  const compact = pool.pack(raw)
  assert.ok(compact.length < raw.length / 2)
  const decoded = JSON.parse(Buffer.from(compact,'latin1').toString(),
    (_,v)=>typeof v==='string' ? pool.restore(v) : v)
  assert.deepEqual(decoded,record)
  const encoder = stringPool()
  const encoded = JSON.stringify(record,(_,v)=> typeof v==='string' && v.length>4096 ? encoder.stash(v) : v)
  assert.equal(encoder.unpack(encoded),JSON.stringify(record))
})
