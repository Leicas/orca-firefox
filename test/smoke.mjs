// End-to-end check: starts a throwaway headless Firefox with the signed add-on and drives a local page
// through the exact MCP command that orca-plugin.json declares.
// Usage: node test/smoke.mjs <bridge.xpi> [screenshot.png]
// Needs the native host (see README) and no other Firefox running the add-on.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import assert from 'node:assert/strict'

const [xpi, shotPath] = process.argv.slice(2)
if (!xpi) throw new Error('Usage: node test/smoke.mjs <bridge.xpi> [screenshot.png]')
const FIREFOX = process.env.FIREFOX_BIN ?? {
  win32: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
  darwin: '/Applications/Firefox.app/Contents/MacOS/firefox',
  linux: 'firefox'
}[process.platform]
const win = process.platform === 'win32'
const plugin = JSON.parse(fs.readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
const { command, args } = plugin.contributes.mcpServers[0]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const PAGE = `<!doctype html><title>Orca smoke</title><h1>Firefox smoke page</h1>
<label>Name <input id="name"></label>
<label>Colour <select id="colour"><option>red</option><option>blue</option></select></label>
<label>Notes <textarea id="notes"></textarea></label>
<button onclick="console.log('greeted '+document.querySelector('#name').value);
document.querySelector('#out').textContent='Hello '+document.querySelector('#name').value+' '+document.querySelector('#colour').value+' '+document.querySelector('#notes').value">Greet</button>
<p id="out">waiting</p><script>fetch('/api/ping')</script>`

// One client process is one agent session, as in Orca.
function startAgent() {
  // npx is a .cmd on Windows, which only a shell can start.
  const child = win
    ? spawn([command, ...args].join(' '), { cwd: os.homedir(), shell: true, stdio: ['pipe', 'pipe', 'inherit'] })
    : spawn(command, args, { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map()
  let nextId = 1
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 90_000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        message.error ? reject(new Error(message.error.message)) : resolve(message.result)
      })
      send({ id, method, params })
    })
  return {
    async init() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
      send({ method: 'notifications/initialized' })
      return (await request('tools/list', {})).tools.map((tool) => tool.name)
    },
    raw: (name, input = {}) => request('tools/call', { name, arguments: input }),
    async call(name, input) {
      const result = await this.raw(name, input)
      const text = result.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      if (result.isError) throw new Error(`${name}: ${text}`)
      return { text, image: result.content.find((block) => block.type === 'image') }
    },
    close: () => child.stdin.end()
  }
}

const server = http.createServer((req, res) => {
  res.setHeader('content-type', req.url === '/' ? 'text/html' : 'application/json')
  res.end(req.url === '/' ? PAGE : '{}')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-firefox-smoke-'))
fs.mkdirSync(path.join(profile, 'extensions'))
fs.copyFileSync(xpi, path.join(profile, 'extensions', 'claude-code-bridge@llyfn.github.io.xpi'))
fs.writeFileSync(path.join(profile, 'user.js'), [
  ['extensions.autoDisableScopes', 0],
  ['browser.shell.checkDefaultBrowser', false],
  ['browser.aboutwelcome.enabled', false],
  ['datareporting.policy.dataSubmissionEnabled', false],
  ['app.update.enabled', false]
].map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n'))
const firefox = spawn(FIREFOX, ['--headless', '--no-remote', '--profile', profile, 'about:blank'], { stdio: 'ignore' })

const agents = []
const step = (name) => console.log(`ok - ${name}`)
try {
  const a = startAgent()
  agents.push(a)
  const tools = await a.init()
  for (const name of ['navigate', 'computer', 'read_page', 'form_input', 'read_console_messages']) assert(tools.includes(name), name)
  step(`agent sees ${tools.length} tools`)

  let context
  for (let attempt = 0; !context; attempt++) {
    const result = await a.raw('tabs_context', { createIfEmpty: true, name: 'Smoke' })
    if (!result.isError) context = result.content[0].text
    else if (attempt > 40) throw new Error(result.content[0].text)
    else await sleep(1000)
  }
  const tabId = Number(context.match(/"tabId":\s*(\d+)/)[1])
  step(`session window opened, tab ${tabId}`)

  await a.call('navigate', { tabId, url })
  const refOf = async (query) => (await a.call('find', { tabId, query })).text.match(/(?:f\d+_)?ref_\d+/)[0]
  await a.call('form_input', { tabId, ref: await refOf('Name'), value: 'Orca' })
  await a.call('form_input', { tabId, ref: await refOf('Colour'), value: 'blue' })
  await a.call('computer', { tabId, action: 'left_click', ref: await refOf('Notes') })
  await a.call('computer', { tabId, action: 'type', text: 'typed' })
  step('filled a field and a select, typed in a textarea')

  await a.call('computer', { tabId, action: 'left_click', ref: await refOf('Greet button') })
  assert.match((await a.call('read_page', { tabId })).text, /Hello Orca blue typed/)
  step('clicked the button and read the result')

  const { image } = await a.call('computer', { tabId, action: 'screenshot' })
  assert(image?.data.length > 1000)
  if (shotPath) fs.writeFileSync(shotPath, Buffer.from(image.data, 'base64'))
  step(`took a screenshot (${image.mimeType})`)

  await sleep(500)
  assert.match((await a.call('read_console_messages', { tabId, pattern: 'greeted' })).text, /greeted Orca/)
  assert.match((await a.call('read_network_requests', { tabId, urlPattern: '/api/ping' })).text, /api\/ping/)
  step('read console and network logs')

  const b = startAgent()
  agents.push(b)
  await b.init()
  await b.call('tabs_context', { createIfEmpty: true })
  assert.equal((await b.raw('read_page', { tabId })).isError, true)
  step("a second agent cannot touch the first agent's tab")
  console.log('PASS')
} finally {
  for (const agent of agents) agent.close()
  // On Windows firefox.exe relaunches itself under another pid, so find it by its throwaway profile.
  if (win) {
    const script = `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
    spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' })
  }
  else firefox.kill()
  server.close()
  await sleep(1500)
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}
process.exit(0)
