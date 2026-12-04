// Everything the log tab shows: the launcher's own steps, the system's output and log files
// (Laravel, Apache, MySQL), read as they grow. Also cleans logs older than 30 days.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { knownError } from './knownErrors.js'

export const KEEP_DAYS = 30
const MAX_ENTRIES = 3000
const MAX_TEXT = 2000
const MAX_DETAIL_LINES = 40

const day = (t = Date.now()) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/* ---------------------------------------------------------------- parsers: one line -> entry */

const LARAVEL_LEVEL = { DEBUG: 'info', INFO: 'info', NOTICE: 'info', WARNING: 'warn', ERROR: 'error', CRITICAL: 'error', ALERT: 'error', EMERGENCY: 'error' }

/** `[2026-12-04 07:47:11] local.ERROR: message` (UTC unless the system says otherwise) */
export function parseLaravel(line, utc = true) {
  const m = line.match(/^\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\] [\w-]+\.(\w+): (.*)$/)
  if (!m) return null
  return { time: Date.parse(`${m[1]}T${m[2]}${utc ? 'Z' : ''}`), level: LARAVEL_LEVEL[m[3].toUpperCase()] || 'info', text: m[4] }
}

const APACHE_LEVEL = { emerg: 'error', alert: 'error', crit: 'error', error: 'error', warn: 'warn' }

/** `[Fri Dec 04 10:27:05.123456 2026] [ssl:warn] [pid 123] AH01909: ...` */
export function parseApache(line) {
  const m = line.match(/^\[([^\]]+)\] \[(?:[\w]+:)?(\w+)\] (?:\[pid [^\]]+\] )?(?:\[client [^\]]+\] )?(.*)$/)
  if (!m) return null
  const time = Date.parse(m[1].replace(/\.\d+/, '').replace(/^\w+ /, ''))
  return { time: Number.isNaN(time) ? Date.now() : time, level: APACHE_LEVEL[m[2]] || 'info', text: m[3] }
}

/** MariaDB / MySQL: `2026-12-04 10:27:05 0 [ERROR] ...` or `2026-12-04T10:27:05.123Z 0 [Warning] ...` */
export function parseMysql(line) {
  const m = line.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2}:\d{2})\S*\s+\d+\s+\[(\w+)\]\s*(?:\[[^\]]*\]\s*)*(.*)$/)
  if (!m) return null
  const level = /^err/i.test(m[3]) ? 'error' : /^warn/i.test(m[3]) ? 'warn' : 'info'
  return { time: Date.parse(`${m[1]}T${m[2].padStart(8, '0')}`), level, text: m[4] }
}

/**
 * PHP's own web server. Each request writes lines (Accepted, Closing, "[200]: GET /..."): they
 * go to the file only. Errors and requests the system failed (5xx) are shown.
 */
export function parsePhpServer(line) {
  const text = line.replace(/^\[\d+\] /, '').replace(/^\[[A-Z][a-z]{2} [A-Z][a-z]{2} +\d+ [\d:]+ \d{4}\] /, '')
  if (!text.trim()) return null
  if (/ (Accepted|Closing)$/.test(text) || /\[(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\] URI: /.test(text)) return { hidden: true }
  const access = text.match(/^\S+ \[(\d{3})\]: (\w+) (\S+)/)
  if (access) return Number(access[1]) >= 500 ? { level: 'error', text: `${access[1]} ${access[2]} ${access[3]}` } : { hidden: true }
  if (/PHP (Fatal|Parse) error|Failed to listen|Uncaught/i.test(text)) return { level: 'error', text }
  if (/PHP (Warning|Notice|Deprecated)/i.test(text)) return { level: 'warn', text }
  return { level: 'info', text }
}

/* ---------------------------------------------------------------- the hub */

export class LogHub extends EventEmitter {
  constructor() {
    super()
    this.entries = []
    this.nextId = 1
    this.tails = []
    this.dir = null // the launcher's log folder (storage/logs/launcher)
  }

  /** Where the launcher writes its own log and the system's output, one file per day. */
  setDir(dir) {
    this.dir = dir
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch {
      this.dir = null
    }
  }

  writeFile(name, line) {
    if (!this.dir) return
    try {
      fs.appendFileSync(path.join(this.dir, `${name}-${day()}.log`), line + '\n')
    } catch {
      /* the log must never stop the system */
    }
  }

  add({ source, level = 'info', text, detail, time = Date.now(), k, p }) {
    text = String(text ?? '')
    const entry = { id: this.nextId++, time, source, level, text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text }
    if (detail) entry.detail = detail
    if (k) entry.k = k
    if (p) entry.p = p
    if (level !== 'info' || source !== 'app') {
      const known = knownError(`${text}\n${detail || ''}`)
      if (known) entry.known = known
    }
    this.entries.push(entry)
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES)
    this.emit('entry', entry)
    return entry
  }

  /** A launcher message: `k` is the text's key on the screen, `text` the English for the file. */
  launcher(level, k, p, text, detail) {
    this.writeFile('launcher', `[${new Date().toISOString()}] ${level.toUpperCase()} ${text}${detail ? `\n${detail}` : ''}`)
    return this.add({ source: 'launcher', level, k, p, text, detail })
  }

  /** One line of the system's output (PHP's web server). */
  appLine(line) {
    if (!line.trim()) return
    this.writeFile('php-server', line)
    const parsed = parsePhpServer(line)
    if (!parsed || parsed.hidden) return
    // Each of PHP's workers says the same when it starts: once is enough
    const now = Date.now()
    if (this.lastApp && this.lastApp.text === parsed.text && now - this.lastApp.time < 5000) return
    this.lastApp = { text: parsed.text, time: now }
    this.add({ source: 'app', ...parsed })
  }

  /**
   * Follows a log file as it grows. `parse(line)` returns an entry, or null for a line that
   * continues the one before (a stack trace). Starts with the last part of the file.
   */
  follow(source, file, parse, { history = 64 * 1024, historyDays = 3 } = {}) {
    const tail = { source, file, offset: null, rest: '', pending: null, timer: null }
    const since = Date.now() - historyDays * 86400000
    const flush = () => {
      if (tail.pending) {
        const p = tail.pending
        tail.pending = null
        if (!tail.loading || p.time >= since) this.add({ source, ...p, detail: p.detail?.join('\n') })
      }
    }
    const take = (chunk) => {
      const lines = (tail.rest + chunk).split(/\r?\n/)
      tail.rest = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        const parsed = parse(line)
        if (parsed) {
          flush()
          if (parsed.hidden) continue
          tail.pending = { ...parsed, time: parsed.time || Date.now() }
        } else if (tail.pending) {
          tail.pending.detail = tail.pending.detail || []
          if (tail.pending.detail.length < MAX_DETAIL_LINES) tail.pending.detail.push(line)
        } else if (!tail.loading) {
          this.add({ source, level: 'info', text: line })
        }
      }
      clearTimeout(tail.timer)
      tail.timer = setTimeout(flush, 1200)
    }
    const read = () => {
      let size
      try {
        size = fs.statSync(file).size
      } catch {
        tail.offset = 0
        return
      }
      if (tail.offset === null) {
        // First look: the last part of the file, as history
        tail.offset = Math.max(0, size - history)
        tail.loading = true
      }
      if (size < tail.offset) tail.offset = 0 // the file was emptied or replaced
      if (size === tail.offset) return
      try {
        const fd = fs.openSync(file, 'r')
        const length = Math.min(size - tail.offset, 1024 * 1024)
        const buffer = Buffer.alloc(length)
        fs.readSync(fd, buffer, 0, length, tail.offset)
        fs.closeSync(fd)
        let chunk = buffer.toString('utf8')
        if (tail.loading && tail.offset > 0) chunk = chunk.slice(chunk.indexOf('\n') + 1) // a part line
        tail.offset += length
        take(chunk)
        if (tail.loading) {
          flush()
          tail.loading = false
        }
      } catch {
        /* unreadable for now (another program holds it): try again later */
      }
    }
    read()
    tail.interval = setInterval(read, 1000)
    this.tails.push(tail)
    return tail
  }

  stopFollowing() {
    for (const t of this.tails) {
      clearInterval(t.interval)
      clearTimeout(t.timer)
    }
    this.tails = []
  }
}

/* ---------------------------------------------------------------- cleaning */

/** Deletes the files in `dir` not changed for `days` days. */
export function deleteOldFiles(dir, days = KEEP_DAYS, now = Date.now()) {
  let removed = 0
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return 0
  }
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const st = fs.statSync(file)
      if (st.isFile() && name.endsWith('.log') && now - st.mtimeMs > days * 86400000) {
        fs.unlinkSync(file)
        removed++
      }
    } catch {
      /* in use: next time */
    }
  }
  return removed
}

/**
 * Removes the entries older than `days` days from the start of a log file that grows forever
 * (Laravel's laravel.log, the Mac's Apache log). `dateOf(line)` gives a line's time or null.
 * Run it while nothing writes to the file.
 */
export function trimOldLines(file, dateOf, days = KEEP_DAYS, now = Date.now()) {
  let text
  try {
    const st = fs.statSync(file)
    if (st.size === 0) return 0
    if (st.size > 200 * 1024 * 1024) {
      // Far too big to read: keep its last 20 MB
      const fd = fs.openSync(file, 'r')
      const buffer = Buffer.alloc(20 * 1024 * 1024)
      fs.readSync(fd, buffer, 0, buffer.length, st.size - buffer.length)
      fs.closeSync(fd)
      text = buffer.toString('utf8')
      text = text.slice(text.indexOf('\n') + 1)
      fs.writeFileSync(file, text)
      return st.size - Buffer.byteLength(text)
    }
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return 0
  }
  const cutoff = now - days * 86400000
  const lines = text.split('\n')
  let first = -1
  for (let i = 0; i < lines.length; i++) {
    const t = dateOf(lines[i])
    if (t === null || Number.isNaN(t)) continue
    if (t >= cutoff) {
      first = i
      break
    }
  }
  if (first === 0) return 0
  const kept = first === -1 ? '' : lines.slice(first).join('\n')
  if (first === -1 && !lines.some((l) => dateOf(l) !== null)) return 0 // no dates found: leave it
  fs.writeFileSync(file, kept)
  return Buffer.byteLength(text) - Buffer.byteLength(kept)
}

export const laravelDate = (line) => parseLaravel(line)?.time ?? null
export const apacheDate = (line) => {
  const p = parseApache(line)
  return p ? p.time : null
}
