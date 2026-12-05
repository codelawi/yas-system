// Small helpers for running programs and checking ports and addresses (Node only, no Electron).
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'

export const isWin = process.platform === 'win32'
export const isMac = process.platform === 'darwin'

/**
 * Runs a program and waits for it. Never throws: resolves to { code, out } with stdout and
 * stderr together (code -1 when it could not start, with the reason in out).
 */
export function run(cmd, args = [], { cwd, env, timeout = 120000, input } = {}) {
  return new Promise((resolve) => {
    let out = ''
    let child
    try {
      child = spawn(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, windowsHide: true })
    } catch (e) {
      resolve({ code: -1, out: String(e.message || e) })
      return
    }
    const timer = timeout ? setTimeout(() => { out += `\n(stopped after ${timeout / 1000} s)`; killTree(child.pid) }, timeout) : null
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { out += d })
    child.on('error', (e) => { out += String(e.message || e) })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({ code: code ?? -1, out: out.trim() })
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin?.end()
  })
}

/** PowerShell's -EncodedCommand text for a script: no quoting problems, output in UTF-8. */
export function encodePowershell(script) {
  const full = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n${script}`
  return Buffer.from(full, 'utf16le').toString('base64')
}

/** Runs a PowerShell script (Windows). */
export function powershell(script, opts) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowershell(script)], opts)
}

/** True when something listens on the port. */
export function portOpen(port, host = '127.0.0.1', timeout = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host })
    const done = (ok) => { socket.destroy(); resolve(ok) }
    socket.setTimeout(timeout, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/**
 * GET a URL. Resolves to { status, body, error }. For https: `ca` (PEM) is trusted, `servername`
 * is the name asked for (SNI + Host), as a phone asks for repo.local.
 */
export function request(url, { timeout = 5000, ca, servername, host } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url)
    const lib = u.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: 'GET',
        timeout,
        headers: host || servername ? { Host: host || servername } : {},
        ...(u.protocol === 'https:' ? { ca, servername: servername || u.hostname, rejectUnauthorized: true } : {}),
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (d) => { if (body.length < 4000) body += d })
        res.on('end', () => resolve({ status: res.statusCode, body }))
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (e) => resolve({ status: 0, error: e.code || e.message }))
    req.end()
  })
}

export const urlOk = async (url, opts) => (await request(url, opts)).status === 200

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Waits up to `seconds` for check() to be true. */
export async function waitFor(check, seconds, { every = 1000 } = {}) {
  const until = Date.now() + seconds * 1000
  for (;;) {
    if (await check()) return true
    if (Date.now() > until) return false
    await sleep(every)
  }
}

/** The first existing file in the list. */
export const firstExisting = (paths) => paths.find((p) => p && fs.existsSync(p)) || null

/** Finds a program in the PATH (like `which` / `where`). */
export function which(name) {
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.BAT;.CMD').split(';') : ['']
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const file = path.join(dir, isWin && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name)
      try {
        if (fs.statSync(file).isFile()) return file
      } catch {
        /* not here */
      }
    }
  }
  return null
}

/** Stops a process and everything it started. */
export async function killTree(pid) {
  if (!pid) return
  if (isWin) {
    await run('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 15000 })
    return
  }
  await run('pkill', ['-TERM', '-P', String(pid)], { timeout: 5000 })
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    /* already gone */
  }
}

export function alive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** Running processes as [{ pid, command }] (command line included). */
export async function processes() {
  if (isWin) {
    const { out } = await powershell('Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress', { timeout: 30000 })
    try {
      return [].concat(JSON.parse(out)).map((p) => ({ pid: p.ProcessId, name: p.Name, command: p.CommandLine || '' }))
    } catch {
      return []
    }
  }
  const { out } = await run('ps', ['-axo', 'pid=,command='], { timeout: 10000 })
  return out
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), name: path.basename(m[2].split(' ')[0]), command: m[2] }))
}

/** Reads KEY=value lines of a .env file (quotes removed). */
export function readEnv(file) {
  const values = {}
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return values
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!m) continue
    let v = m[2]
    if (v.length > 1 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(["\\$])/g, '$1')
    else if (v.length > 1 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1)
    else v = v.replace(/\s+#.*$/, '') // a comment after the value
    values[m[1]] = v
  }
  return values
}

/**
 * Changes KEY=value lines of a .env file, adding the missing ones; other lines stay as they are.
 * `raw`: the values are written as given, without quotes.
 */
export function writeEnv(file, changes, { raw: asGiven = false } = {}) {
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  for (const [key, raw] of Object.entries(changes)) {
    const value = !asGiven && /[\s#"'=$]/.test(raw) ? `"${String(raw).replace(/(["\\$])/g, '\\$1')}"` : String(raw)
    const re = new RegExp(`^[ \\t]*${key}[ \\t]*=[^\\r\\n]*`, 'm')
    if (re.test(text)) text = text.replace(re, () => `${key}=${value}`)
    else text += (text && !text.endsWith('\n') ? eol : '') + `${key}=${value}${eol}`
  }
  fs.writeFileSync(file, text)
}

/** A new APP_KEY, as `php artisan key:generate` makes it (AES-256-CBC: 32 random bytes). */
export const newAppKey = () => `base64:${randomBytes(32).toString('base64')}`
