import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ServerPool, clientAddress, deviceKind, serversFor } from '../pool.js'
import { sleep, waitFor } from '../proc.js'

// A stand-in for PHP's web server: refuses a second request while it works on one
const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-test-')), 'server.mjs')
fs.writeFileSync(
  script,
  `import http from 'node:http'
let busy = false
http.createServer((req, res) => {
  if (busy) { res.writeHead(500); return res.end('two at once') }
  busy = true
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    if (req.url === '/die') process.exit(1)
    const ms = Number(new URL(req.url, 'http://x').searchParams.get('ms') || 0)
    setTimeout(() => {
      busy = false
      res.writeHead(200, { 'X-Repo-User': encodeURIComponent('سالم'), 'X-Repo-Device': '' })
      res.end(JSON.stringify({ pid: process.pid, url: req.url, size: Buffer.concat(chunks).length, pool: req.headers['x-repo-pool'] }))
    }, ms)
  })
}).listen(Number(process.argv[2]), '127.0.0.1')`,
)

async function makePool(t, options = {}) {
  const pool = new ServerPool({ port: 0, command: (port) => ({ file: process.execPath, args: [script, String(port)], env: process.env }), options: { tick: 50, ...options } })
  t.after(() => pool.stop())
  assert.deepEqual(await pool.start(), {})
  return pool
}

function ask(pool, url, { ip = '10.0.0.1', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: pool.port, path: url, method: body ? 'POST' : 'GET', headers: { 'X-Forwarded-For': ip, ...headers } }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: text.startsWith('{') ? JSON.parse(text) : text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('One server more than the devices, between the least and the most', () => {
  const opt = { min: 2, max: 12, spare: 1 }
  assert.deepEqual([0, 1, 2, 4, 11, 30].map((n) => serversFor(n, opt)), [2, 2, 3, 5, 12, 12])
})

test('Devices: the address Apache wrote, and what they are', () => {
  assert.equal(clientAddress({ 'x-forwarded-for': '1.1.1.1, 192.168.1.7' }), '192.168.1.7')
  assert.equal(clientAddress({ 'x-forwarded-for': '127.0.0.1' }), 'local')
  assert.equal(clientAddress({}), 'local')
  assert.equal(clientAddress({ 'x-forwarded-for': '192.168.1.2' }, (ip) => ip === '192.168.1.2'), 'local')
  assert.equal(deviceKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone')
  assert.equal(deviceKind('Mozilla/5.0 (Linux; Android 15)'), 'Android')
})

test('A long request does not keep the others waiting, and no server gets two at once', async (t) => {
  const pool = await makePool(t)
  await waitFor(() => pool.servers.filter((s) => s.ready).length === 2, 10, { every: 20 })
  const long = ask(pool, '/insert?ms=1500')
  await sleep(50)
  const at = Date.now()
  const quick = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(pool, `/a%2Fb?ms=5&i=${i}`, { ip: '10.0.0.2' })))
  assert.ok(Date.now() - at < 1200)
  assert.ok(quick.every((r) => r.status === 200))
  assert.match(quick[0].json.url, /^\/a%2Fb/) // passed on unchanged
  assert.equal((await long).status, 200)
})

test('Servers are added as devices come and stopped when they leave', async (t) => {
  const pool = await makePool(t, { activeFor: 1200, idleFor: 100 })
  await Promise.all([1, 2, 3, 4].map((n) => ask(pool, '/', { ip: `10.0.0.${n}` })))
  assert.ok(await waitFor(() => pool.servers.filter((s) => s.ready).length === 5, 10, { every: 20 }))
  assert.equal(pool.status().devices.filter((d) => d.active).length, 4)
  assert.ok(await waitFor(() => pool.servers.length === 2, 10, { every: 20 }))
})

test('A server that stops is replaced, and the pool goes on', async (t) => {
  const pool = await makePool(t)
  assert.equal((await ask(pool, '/die')).status, 503)
  assert.equal((await ask(pool, '/')).status, 200)
  assert.ok(await waitFor(() => pool.servers.filter((s) => s.ready).length === 2, 10, { every: 20 }))
})

test('Bodies pass whole; the person is shown here and not sent out', async (t) => {
  const pool = await makePool(t)
  const small = await ask(pool, '/photo', { body: Buffer.alloc(300000, 1) })
  assert.equal(small.json.size, 300000)
  assert.equal(small.json.pool, '1')
  assert.equal(small.headers['x-repo-user'], undefined)
  const big = await ask(pool, '/word', { body: Buffer.alloc(20 * 1024 * 1024, 1), headers: { 'Transfer-Encoding': 'chunked' } })
  assert.equal(big.json.size, 20 * 1024 * 1024)
  const [device] = pool.status().devices
  assert.deepEqual([device.user, device.requests, device.now], ['سالم', 2, 0])
})

test('A phone that goes away does not hold a place', async (t) => {
  const pool = await makePool(t, { max: 2 })
  const req = http.get({ host: '127.0.0.1', port: pool.port, path: '/?ms=300' })
  req.on('error', () => {})
  await sleep(100)
  req.destroy()
  await waitFor(() => pool.servers.every((s) => !s.job), 5, { every: 20 })
  assert.equal((await ask(pool, '/')).status, 200)
})

test('Servers that cannot start are reported', async () => {
  const pool = new ServerPool({ port: 0, command: () => ({ file: process.execPath, args: ['-e', 'console.error("no php"); process.exit(1)'], env: process.env }) })
  assert.deepEqual(await pool.start(), { error: 'failed', detail: 'no php' })
})
