// The system's servers. PHP's web server answers one request at a time, so one of them keeps
// everybody waiting. Here several run: Apache sends every request to this pool (on the system's
// inner port), and each goes to a server that is free. There is always at least one server more
// than the devices at work; more are started as devices come, and stopped when they leave.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import { killTree, sleep, urlOk } from './proc.js'

export const DEFAULTS = {
  min: 2,
  max: 12,
  spare: 1, // servers more than devices
  activeFor: 10 * 60000, // a device counts for this long after its last request
  idleFor: 60000, // a server too many is stopped after this long without work
  hungAfter: 11 * 60000, // longer than Apache waits for an answer (ProxyTimeout 600)
  startTimeout: 30000,
  patience: 250,
  tick: 1000,
}
const BODY_IN_MEMORY = 16 * 1024 * 1024 // requests up to this size are read before a server is taken
const ANSWER_IN_MEMORY = 32 * 1024 * 1024 // answers wait here for a slow phone, not in the server
const FAILS = 5 // servers that stop one after the other without answering anything
const LOCAL = 'local'

/** How many servers for this many devices at work. */
export const serversFor = (devices, { min, max, spare } = DEFAULTS) => Math.min(max, Math.max(min, devices + spare))

/** iPhone, Android, Windows... from the browser's own description. */
export function deviceKind(agent = '') {
  if (/iPhone/i.test(agent)) return 'iPhone'
  if (/iPad/i.test(agent)) return 'iPad'
  if (/Android/i.test(agent)) return 'Android'
  if (/Windows/i.test(agent)) return 'Windows'
  if (/Macintosh|Mac OS X/i.test(agent)) return 'Mac'
  if (/Linux/i.test(agent)) return 'Linux'
  return ''
}

/** The device a request comes from: the last address, written by Apache (the others can be made up). */
export function clientAddress(headers, isLocal = () => false) {
  const last = String(headers['x-forwarded-for'] || '').split(',').pop().trim().replace(/^::ffff:/i, '')
  return !last || last === '::1' || last.startsWith('127.') || isLocal(last) ? LOCAL : last
}

const decode = (v) => {
  try {
    return decodeURIComponent(String(v || ''))
  } catch {
    return ''
  }
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/**
 * Events: 'change' (at most once a second), 'line' (a server's output), 'down' (the servers keep
 * stopping: the pool gave up), 'server' ({ what: 'started' | 'stopped' | 'exited' | 'hung', id, total }).
 */
export class ServerPool extends EventEmitter {
  /** `command(port)` gives { file, args, cwd, env } of one server. */
  constructor({ port, command, isLocal = () => false, options = {} }) {
    super()
    this.port = port
    this.command = command
    this.isLocal = isLocal
    this.opt = { ...DEFAULTS, ...options }
    this.servers = []
    this.devices = new Map()
    this.queue = []
    this.nextId = 1
    this.fails = 0
    this.times = []
    this.stopped = true
  }

  /** Resolves to {} once a server answers and the port is open, or { error, detail }. */
  async start() {
    this.stopped = false
    this.lastOutput = ''
    this.listener = http.createServer((req, res) => this.handle(req, res))
    this.listener.requestTimeout = 0 // a big photo or backup over a slow network
    this.listener.keepAliveTimeout = 65000
    const first = this.launch()
    if (!(await first.up)) {
      await this.stop()
      return { error: 'failed', detail: this.lastOutput }
    }
    const error = await new Promise((resolve) => {
      this.listener.once('error', resolve)
      this.listener.listen(this.port, '127.0.0.1', () => resolve(null))
    })
    if (error) {
      await this.stop()
      return { error: error.code === 'EADDRINUSE' ? 'port_busy' : 'failed', detail: error.message }
    }
    this.port = this.listener.address().port
    this.timer = setInterval(() => this.tick(), this.opt.tick)
    this.resize()
    return {}
  }

  async stop() {
    this.stopped = true
    clearInterval(this.timer)
    for (const job of this.queue.splice(0)) this.refuse(job)
    this.listener?.close()
    this.listener?.closeAllConnections()
    const all = this.servers.splice(0)
    await Promise.all(all.map((s) => killTree(s.child?.pid)))
  }

  /** At least one server answers requests. */
  alive() {
    return !this.stopped && this.servers.some((s) => s.ready)
  }

  /* ---------------------------------------------------------------- servers */

  launch() {
    const taken = new Set(this.servers.map((s) => s.id))
    let id = 1
    while (taken.has(id)) id++
    const server = { id, ready: false, job: null, served: 0, port: null, idleSince: Date.now(), child: null, last: null }
    this.servers.push(server)
    server.up = this.boot(server)
    return server
  }

  async boot(server) {
    try {
      server.port = await freePort()
      if (this.stopped || server.gone) return false
      const { file, args, cwd, env } = this.command(server.port)
      const child = spawn(file, args, { cwd, env, windowsHide: true })
      server.child = child
      let tail = ''
      const onData = (d) => {
        const lines = (tail + d.toString()).split(/\r?\n/)
        tail = lines.pop()
        for (const line of lines) {
          if (line.trim()) this.lastOutput = line
          this.emit('line', line)
        }
      }
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.on('error', (e) => {
        this.lastOutput = e.message
        this.emit('line', `PHP Fatal error: ${e.message}`)
        this.exited(server)
      })
      child.on('exit', () => this.exited(server))
    } catch (e) {
      this.lastOutput = e.message
      this.exited(server)
      return false
    }
    const until = Date.now() + this.opt.startTimeout
    while (!server.gone && Date.now() < until) {
      if (await urlOk(`http://127.0.0.1:${server.port}/api/network/ping`, { timeout: 10000 })) {
        if (server.gone) return false
        server.ready = true
        server.idleSince = Date.now()
        this.fails = 0
        this.emit('server', { what: 'started', id: server.id, total: this.servers.length })
        this.next()
        this.changed()
        return true
      }
      await sleep(150)
    }
    if (!server.gone) {
      killTree(server.child?.pid)
      this.exited(server)
    }
    return false
  }

  /** A server stopped by itself (or never answered): another takes its place. */
  exited(server) {
    if (server.gone) return
    server.gone = true
    this.servers = this.servers.filter((s) => s !== server)
    if (this.stopped) return
    this.fails++
    this.emit('server', { what: 'exited', id: server.id, total: this.servers.length })
    this.changed()
    if (this.fails >= FAILS && !this.alive()) {
      this.emit('down')
      return
    }
    setTimeout(() => !this.stopped && this.resize(), Math.min(5000, 200 * this.fails))
  }

  retire(server, what) {
    server.gone = true
    this.servers = this.servers.filter((s) => s !== server)
    this.emit('server', { what, id: server.id, total: this.servers.length })
    this.changed()
    return killTree(server.child?.pid)
  }

  activeDevices() {
    const since = Date.now() - this.opt.activeFor
    return [...this.devices.values()].filter((d) => d.lastAt >= since || d.now > 0)
  }

  /** Starts the servers missing, or stops the ones too many (never one at work). */
  resize() {
    if (this.stopped) return
    const want = serversFor(this.activeDevices().length, this.opt)
    while (this.servers.length < want) this.launch()
    if (this.servers.length > want && !this.queue.length) {
      const idle = this.servers.filter((s) => s.ready && !s.job && Date.now() - s.idleSince > this.opt.idleFor)
      const last = idle.sort((a, b) => b.id - a.id)[0]
      if (last) this.retire(last, 'stopped')
    }
  }

  tick() {
    const now = Date.now()
    for (const s of this.servers) {
      if (s.job && now - s.job.startedAt > this.opt.hungAfter) {
        this.retire(s, 'hung')
      }
    }
    // Devices gone for a day are forgotten
    for (const [key, d] of this.devices) if (!d.now && now - d.lastAt > 86400000) this.devices.delete(key)
    this.resize()
    const active = this.activeDevices().length
    if (active !== this.lastActive) this.dirty = true // a device left
    this.lastActive = active
    if (this.dirty) {
      this.dirty = false
      this.emit('change', this.status())
    }
  }

  changed() {
    this.dirty = true
  }

  /* ---------------------------------------------------------------- requests */

  handle(req, res) {
    const job = { req, res, body: null, at: Date.now(), startedAt: null, device: this.seen(req) }
    req.on('error', () => {})
    res.on('error', () => {})
    res.on('close', () => {
      job.left = true // the phone went away: no server is taken for it any more
      const i = this.queue.indexOf(job)
      if (i >= 0) this.queue.splice(i, 1)
    })
    const length = Number(req.headers['content-length'] || 0)
    if (!length && !req.headers['transfer-encoding']) {
      job.body = Buffer.alloc(0)
      req.resume()
      return this.add(job)
    }
    if (length > BODY_IN_MEMORY) return this.add(job) // streamed
    const chunks = []
    let size = 0
    const onData = (c) => {
      chunks.push(c)
      size += c.length
      if (size <= BODY_IN_MEMORY) return
      // Sent without its size, and big: the rest is streamed after what was read
      req.off('data', onData)
      req.off('end', onEnd)
      req.pause()
      job.head = chunks
      this.add(job)
    }
    const onEnd = () => {
      job.body = Buffer.concat(chunks)
      this.add(job)
    }
    req.on('data', onData)
    req.on('end', onEnd)
  }

  /** Remembers the device of a request. The launcher's own checks are not a device. */
  seen(req) {
    if (!req.headers['x-forwarded-for'] && req.url.startsWith('/api/network/ping')) return null
    const key = clientAddress(req.headers, this.isLocal)
    let d = this.devices.get(key)
    if (!d) {
      d = { key, firstAt: Date.now(), requests: 0, now: 0, kind: '', name: '', user: '', server: null }
      this.devices.set(key, d)
    }
    d.lastAt = Date.now()
    d.requests++
    d.kind = deviceKind(req.headers['user-agent']) || d.kind
    this.changed()
    return d
  }

  add(job) {
    if (job.left) return
    if (this.stopped) return this.refuse(job)
    this.queue.push(job)
    this.next()
    // Still waiting after a moment (not just a page opening its files): one more server, up to the most allowed
    if (this.queue.includes(job)) {
      setTimeout(() => {
        if (this.queue.includes(job) && this.servers.every((s) => s.ready) && this.servers.length < this.opt.max) this.launch()
      }, this.opt.patience)
    }
  }

  next() {
    while (this.queue.length) {
      // The first free one, so the last ones stay idle and can be stopped
      const server = this.servers.filter((s) => s.ready && !s.job).sort((a, b) => a.id - b.id)[0]
      if (!server) return
      this.send(server, this.queue.shift())
    }
  }

  refuse(job) {
    if (job.res.headersSent) job.res.destroy()
    else {
      job.res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '2' })
      job.res.end('{"message":"server_busy"}')
    }
  }

  send(server, job) {
    const { req, res, device } = job
    job.startedAt = Date.now()
    server.job = job
    if (device) {
      device.now++
      device.server = server.id
      server.last = device.key
    }
    this.changed()

    let finished = false
    const done = () => {
      if (finished) return
      finished = true
      if (device) {
        device.now--
        server.served++
        this.times.push({ at: Date.now(), wait: job.startedAt - job.at, work: Date.now() - job.startedAt })
        if (this.times.length > 500) this.times.splice(0, 100)
      }
      if (server.job === job) server.job = null
      server.idleSince = Date.now()
      this.changed()
      this.next()
    }

    const headers = { ...req.headers, connection: 'close', 'x-repo-pool': '1' }
    delete headers.expect
    delete headers['keep-alive']
    if (job.body) {
      delete headers['transfer-encoding']
      if (job.body.length || req.headers['content-length']) headers['content-length'] = job.body.length
    }
    const up = http.request({ host: '127.0.0.1', port: server.port, method: req.method, path: req.url, headers, agent: false }, (answer) => {
      job.answered = true
      const out = { ...answer.headers }
      if (device && out['x-repo-user'] !== undefined) {
        device.user = decode(out['x-repo-user']) || device.user
        device.name = decode(out['x-repo-device'])
      }
      for (const h of ['x-repo-user', 'x-repo-device', 'connection', 'keep-alive', 'transfer-encoding']) delete out[h]
      if (!res.destroyed) res.writeHead(answer.statusCode, answer.statusMessage, out)
      answer.on('data', (c) => {
        if (res.destroyed) return // the server finishes its work all the same
        res.write(c)
        if (res.writableLength > ANSWER_IN_MEMORY) {
          answer.pause()
          const go = () => {
            res.off('drain', go)
            res.off('close', go)
            answer.resume()
          }
          res.on('drain', go)
          res.on('close', go)
        }
      })
      answer.on('end', () => {
        res.end()
        done()
      })
      answer.on('close', () => {
        if (!answer.complete) res.destroy() // cut off: never shown as a whole answer
        done()
      })
      answer.on('error', () => {})
    })
    up.on('error', (e) => {
      // The server was gone before it got the request: nothing was done, another server takes it
      const again = e.code === 'ECONNREFUSED' && job.body && !job.again && !job.left && !this.stopped
      if (e.code === 'ECONNREFUSED' && !server.gone) {
        killTree(server.child?.pid)
        this.exited(server)
      }
      done()
      if (job.answered) return
      if (again) {
        job.again = true
        this.add(job)
      } else if (!res.destroyed) this.refuse(job)
    })
    if (job.body) up.end(job.body)
    else {
      for (const c of job.head || []) up.write(c)
      req.on('aborted', () => up.destroy())
      req.pipe(up)
    }
  }

  /* ---------------------------------------------------------------- what the Servers tab shows */

  status() {
    const now = Date.now()
    const active = new Set(this.activeDevices())
    const recent = this.times.filter((t) => now - t.at < 60000)
    const average = (k) => (recent.length ? Math.round(recent.reduce((sum, t) => sum + t[k], 0) / recent.length) : 0)
    return {
      max: this.opt.max,
      waiting: this.queue.length,
      perMinute: recent.length,
      averageWait: average('wait'),
      averageWork: average('work'),
      servers: [...this.servers]
        .sort((a, b) => a.id - b.id)
        .map((s) => ({
          id: s.id,
          state: !s.ready ? 'starting' : s.job ? 'busy' : 'free',
          device: s.job?.device?.key || null,
          since: s.job?.startedAt || null,
          last: s.last,
          served: s.served,
        })),
      devices: [...this.devices.values()]
        .sort((a, b) => a.firstAt - b.firstAt)
        .map((d) => ({ key: d.key, local: d.key === LOCAL, kind: d.kind, name: d.name, user: d.user, active: active.has(d), now: d.now, server: d.server, requests: d.requests, lastAt: d.lastAt })),
    }
  }
}
