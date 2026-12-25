import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const { chromium } = await import(join(process.env.PLAYWRIGHT_DRIVER, 'index.mjs'))
const decode = value => Buffer.from(value, 'latin1').toString('utf8')
const steps = []
const fixtures = []
export function fixture(name, text) { fixtures.push([name, text]) }
export function fill(selector, value) { steps.push(page => page.locator(selector).fill(value)) }
export function choose(selector, value) { steps.push(page => page.locator(selector).selectOption(value)) }
export function click(selector) { steps.push(page => page.locator(selector).click()) }
export function visible(selector, hasText) {
  steps.push(page => page.locator(selector, { hasText: decode(hasText) }).waitFor({ state: 'visible' }))
}
export function hidden(selector, hasText) {
  steps.push(page => page.locator(selector, { hasText: decode(hasText) }).waitFor({ state: 'hidden' }))
}
export function acceptDialog(value) {
  steps.push(page => { page.once('dialog', dialog => dialog.accept(value)) })
}
export function mock(path, body) {
  steps.push(page => page.route('**' + path, route => route.fulfill({ json: JSON.parse(body) })))
}
let release
export function hold(path) {
  steps.push(page => {
    const response = new Promise(resolve => { release = resolve })
    return page.route('**' + path, async route => route.fulfill({ json: await response }))
  })
}
export function respond(body) { steps.push(() => release(JSON.parse(body))) }
const ids = new Map()
export function rememberSession(name) {
  steps.push(async page => {
    const id = await page.locator('#sessions [aria-current="true"]').getAttribute('data-value')
    if (!id || [...ids.values()].includes(id)) throw new Error('Expected a distinct session ID for ' + name)
    ids.set(name, id)
  })
}
export function visitSession(name) {
  steps.push(page => page.goto(new URL('/?session=' + encodeURIComponent(ids.get(name)), page.url()).href))
}
export function restart() {
  steps.push(async (page, restartServer) => {
    const query = new URL(page.url()).search
    await page.goto('about:blank')
    const origin = await restartServer()
    await page.goto(origin + '/' + query)
  })
}
export function reload() { steps.push(page => page.reload()) }

async function test() {
  const home = mkdtempSync(join(tmpdir(), 'prigh-browser-'))
  let browser, server, closed
  try {
    for (const [name, text] of fixtures) writeFileSync(join(home, name), text)
    browser = await chromium.launch({ channel: 'chromium', headless: true, timeout: 120000 })
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error))
    page.on('response', res => {
      if (res.status() >= 400) errors.push(new Error(res.status() + ' ' + res.url()))
    })
    async function startServer() {
      server = spawn('./prigh', ['-web'], {
        env: { ...process.env, PORT: '0', PRIGH_FAUX: '1', PRIGH_MODE: 'ask', PRIGH_HOME: home, PRIGH_WORKSPACE: home },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      closed = new Promise(resolve => server.once('close', resolve))
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('No server URL reported')), 10000)
        server.once('error', reject)
        closed.then(code => {
          clearTimeout(timer)
          reject(new Error('Server exited with code ' + code))
        })
        for (const input of [server.stdout, server.stderr]) {
          createInterface({ input }).on('line', line => {
            console.log(line)
            const url = line.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/)
            if (url) {
              clearTimeout(timer)
              resolve(url[0])
            }
          })
        }
      })
    }
    const origin = await startServer()
    await page.goto(origin)
    try {
      const restartServer = async () => {
        server.kill()
        await closed
        return startServer()
      }
      for (const step of steps) await step(page, restartServer)
    } catch (error) {
      console.error(await page.locator('body').innerText(), errors)
      throw error
    }
    if (errors.length) throw new AggregateError(errors, 'Browser errors')
  } finally {
    server?.kill()
    await closed
    await browser?.close()
    rmSync(home, { recursive: true, force: true })
  }
}

export function run() {
  test().then(() => console.log('Chromium integration passed'), error => {
    console.error(error)
    process.exitCode = 1
  })
}
