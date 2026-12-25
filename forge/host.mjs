import { isUtf8 } from 'node:buffer'

const bytes = text => Buffer.from(text).toString('latin1')
export const forgeEnv = name => bytes(process.env[name] ?? '')

export function forgeSend(base, path, scheme, method, body, done) {
  const fail = message => done({ $tag: 'Error', _0: message })
  let url
  try {
    url = new URL(Buffer.from(base, 'latin1').toString())
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
      return fail('Invalid forge URL (HTTPS or loopback HTTP required)')
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + path
  } catch {
    return fail('Invalid PRIGH_FORGE_URL')
  }

  async function request() {
    const headers = { Accept: 'application/json', 'User-Agent': 'prigh' }
    const token = process.env.PRIGH_FORGE_TOKEN
    if (token) headers.Authorization = scheme + ' ' + token
    if (body) headers['Content-Type'] = 'application/json'
    const response = await fetch(url, {
      method, body: body ? Buffer.from(body, 'latin1') : undefined,
      headers, redirect: 'manual', signal: AbortSignal.timeout(20000)
    })
    if (!response.ok) {
      await response.body?.cancel()
      return fail('Forge HTTP ' + response.status)
    }
    const data = Buffer.from(await response.arrayBuffer())
    if (!isUtf8(data)) return fail('Invalid UTF-8 response')
    done({ $tag: 'Ok', _0: data.toString('latin1') })
  }
  request().catch(() => fail('Forge request failed'))
}
