// Updates the system from GitHub: a new version is a GitHub Release (tag v1.4.0) with the full
// package (equipment-repository-v1.4.0.zip, vendor included) and the launcher's exe, built by
// .github/workflows/release.yml. The launcher checks by itself; it installs only when an admin
// presses the button. Before anything changes the data is backed up; if any step fails, the old
// files come back, the database is restored from that backup, and the system starts again.
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isWin, portOpen, run, sleep } from './proc.js'

export const DEFAULT_REPO = 'codelawi/yas-system'
const API = 'https://api.github.com'
const AGENT = 'equipment-repository-launcher'
const CHECK_EVERY = 6 * 3600000
// In backend/: this computer's settings and data, never replaced
const KEEP = new Set(['.env', 'storage'])
// Next to backend/: never replaced either
const NEVER = new Set(['.update', '.git', 'Equipment Repository.exe', 'Equipment Repository.app', 'Equipment Repository.old.exe'])
const RUNNING = ['running', 'problem', 'starting']

class UpdateError extends Error {
  constructor(code, detail = '') {
    super(code)
    this.code = code
    this.detail = detail
  }
}

/* ---------------------------------------------------------------- versions and releases (pure) */

export function parseVersion(v) {
  const m = String(v ?? '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' } : null
}

/** -1, 0 or 1; a test version (1.4.0-rc.1) comes before its release (1.4.0). */
export function compareVersions(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return x ? 1 : y ? -1 : 0
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] > y[k] ? 1 : -1
  if (x.pre === y.pre) return 0
  if (!x.pre || !y.pre) return x.pre ? -1 : 1
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) < 0 ? -1 : 1
}

/** The system's version: the VERSION file a release package carries (none in a copy made with git). */
export function readVersion(root) {
  try {
    const text = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim()
    return parseVersion(text) ? text.replace(/^v/i, '') : null
  } catch {
    return null
  }
}

/** What the launcher needs from GitHub's answer about a release. */
export function releaseInfo(json) {
  if (!json || !parseVersion(json.tag_name)) return null
  const assets = json.assets || []
  const zip = assets.find((a) => /^equipment-repository-.+\.zip$/i.test(a.name))
  const sha = zip && assets.find((a) => a.name === `${zip.name}.sha256`)
  const exe = assets.find((a) => /\.exe$/i.test(a.name))
  const pick = (a) => a && { id: a.id, name: a.name, size: a.size, url: a.url }
  return {
    tag: json.tag_name,
    version: json.tag_name.trim().replace(/^v/i, ''),
    name: json.name || json.tag_name,
    notes: String(json.body || '').slice(0, 20000),
    publishedAt: json.published_at || null,
    url: json.html_url || null,
    zip: pick(zip),
    sha: pick(sha),
    exe: pick(exe),
  }
}

/* ---------------------------------------------------------------- the package (pure file work, tested) */

/** The package's folder inside what was extracted (the zip may hold one folder around it). */
export function packageRoot(dir) {
  if (fs.existsSync(path.join(dir, 'backend', 'artisan'))) return dir
  const inside = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && n !== '__MACOSX')
  if (inside.length === 1 && fs.existsSync(path.join(dir, inside[0], 'backend', 'artisan'))) return path.join(dir, inside[0])
  return null
}

/** What an update replaces (paths relative to the system folder): all the package holds, but backend/.env and backend/storage. */
export function swapList(pkg) {
  const list = []
  for (const name of fs.readdirSync(pkg).sort()) {
    if (NEVER.has(name)) continue
    if (name !== 'backend') list.push(name)
    else for (const child of fs.readdirSync(path.join(pkg, 'backend')).sort()) if (!KEEP.has(child)) list.push(`backend/${child}`)
  }
  return list
}

const exists = (p) => {
  try {
    fs.lstatSync(p)
    return true
  } catch {
    return false
  }
}

/** A rename that waits a little when Windows still holds the file (an antivirus scan, a closing program). */
async function move(from, to) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(e.code)) throw e
      await sleep(400 * (i + 1))
    }
  }
}

/** Removes a file or folder: renamed out of the way at once, deleted as far as Windows allows. */
async function remove(p, trash) {
  if (!exists(p)) return
  const away = path.join(trash, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`)
  fs.mkdirSync(trash, { recursive: true })
  await move(p, away)
  fs.rmSync(away, { recursive: true, force: true, maxRetries: 3 })
}

/**
 * Puts the package's files in place; the files they replace go to `journal.oldDir`. Each move is
 * written to the journal first, so swapOut() can undo it, even after a crash.
 */
export async function swapIn(root, journal, save) {
  fs.mkdirSync(journal.oldDir, { recursive: true })
  for (const rel of swapList(journal.pkg)) {
    const target = path.join(root, rel)
    const entry = { rel, had: exists(target), state: 'moving' }
    journal.entries.push(entry)
    save()
    if (entry.had) {
      fs.mkdirSync(path.dirname(path.join(journal.oldDir, rel)), { recursive: true })
      await move(target, path.join(journal.oldDir, rel))
    }
    entry.state = 'out'
    save()
    fs.mkdirSync(path.dirname(target), { recursive: true })
    await move(path.join(journal.pkg, rel), target)
    entry.state = 'in'
    save()
  }
}

/** Undoes swapIn(): the new files go, the old ones come back. */
export async function swapOut(root, journal, trash) {
  for (const entry of [...journal.entries].reverse()) {
    const target = path.join(root, entry.rel)
    const old = path.join(journal.oldDir, entry.rel)
    const newInPlace = entry.state === 'in' || (entry.state === 'out' && exists(target) && !exists(path.join(journal.pkg, entry.rel)))
    if (newInPlace) await remove(target, trash)
    if (entry.had && exists(old) && !exists(target)) await move(old, target)
  }
}

export function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

// Extracted with PHP's own zip support (the system needs it anyway)
const EXTRACT = '$z = new ZipArchive; if ($z->open($argv[1]) !== true) { echo "CANNOT_OPEN"; exit(2); } if (! $z->extractTo($argv[2])) { echo "CANNOT_EXTRACT"; exit(3); } $z->close(); echo "EXTRACTED";'

/* ---------------------------------------------------------------- the updater */

export class Updater extends EventEmitter {
  /**
   * ctx: root(), repo(), token() (null: none saved), system(), logs,
   * exePath(): the launcher's own exe on Windows (replaced too), or null.
   */
  constructor(ctx) {
    super()
    this.ctx = ctx
    this.busy = false
    this.timer = null
    this.told = null // the version already logged as available
    this.state = { current: null, latest: null, available: false, checking: false, checkedAt: null, error: null, install: null }
  }

  changed() {
    this.emit('state', this.state)
  }

  get root() {
    return this.ctx.root()
  }

  /** A git copy (a developer's) is updated with git, never by replacing its files. */
  get isGitCopy() {
    return exists(path.join(this.root, '.git'))
  }

  headers(accept = 'application/vnd.github+json') {
    const token = this.ctx.token()
    return { Accept: accept, 'User-Agent': AGENT, 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  }

  /** Looks now, then every 6 hours (quietly when offline). */
  watch() {
    clearInterval(this.timer)
    this.timer = setInterval(() => this.check({ quiet: true }), CHECK_EVERY)
    setTimeout(() => this.check({ quiet: true }), 60000)
  }

  async check({ quiet = false } = {}) {
    if (this.state.checking || this.busy || !this.root) return this.state
    this.state.current = readVersion(this.root)
    this.state.checking = true
    this.changed()
    try {
      let res
      try {
        res = await fetch(`${API}/repos/${this.ctx.repo()}/releases/latest`, { headers: this.headers(), signal: AbortSignal.timeout(20000) })
      } catch {
        throw new UpdateError('offline')
      }
      if (res.status === 401) throw new UpdateError('bad_token')
      if (res.status === 403 || res.status === 429) throw new UpdateError(res.headers.get('x-ratelimit-remaining') === '0' ? 'rate_limited' : 'bad_token')
      if (res.status === 404) throw new UpdateError(this.ctx.token() ? 'no_release' : 'no_access')
      if (!res.ok) throw new UpdateError('failed', `HTTP ${res.status}`)
      const info = releaseInfo(await res.json())
      if (!info) throw new UpdateError('no_release')
      const current = this.state.current
      Object.assign(this.state, { latest: info, available: !!info.zip && (!current || compareVersions(info.version, current) > 0), error: null })
      if (this.state.available && this.told !== info.version) {
        this.told = info.version
        this.ctx.logs.launcher('info', 'update_available', { version: info.version }, `A new version is available: ${info.version}.`)
      }
    } catch (e) {
      this.state.error = e.code || 'failed'
      if (!quiet) this.ctx.logs.launcher('warn', `update_check_${this.state.error}`, {}, `Could not check for updates: ${this.state.error} ${e.detail || ''}`)
    } finally {
      this.state.checking = false
      this.state.checkedAt = Date.now()
      this.changed()
    }
    return this.state
  }

  step(step, progress = null) {
    this.state.install = { ...this.state.install, step, progress }
    this.changed()
  }

  /** Downloads a release file (GitHub sends it from elsewhere: the token stays with GitHub). */
  async download(asset, file) {
    let res = await fetch(asset.url, { headers: this.headers('application/octet-stream'), redirect: 'manual', signal: AbortSignal.timeout(60000) }).catch(() => null)
    if (res && res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res = await fetch(res.headers.get('location'), { headers: { 'User-Agent': AGENT } }).catch(() => null)
    }
    if (!res?.ok || !res.body) throw new UpdateError('download_failed', res ? `HTTP ${res.status}` : 'offline')
    const total = Number(res.headers.get('content-length')) || asset.size || 0
    let got = 0
    let shown = 0
    const count = new Transform({
      transform: (chunk, _enc, done) => {
        got += chunk.length
        if (total && got - shown > total / 100) {
          shown = got
          this.step(this.state.install.step, got / total)
        }
        done(null, chunk)
      },
    })
    try {
      await pipeline(Readable.fromWeb(res.body), count, fs.createWriteStream(file))
    } catch (e) {
      throw new UpdateError('download_failed', e.message)
    }
  }

  async text(asset) {
    const file = path.join(this.root, '.update', asset.name)
    await this.download(asset, file)
    return fs.readFileSync(file, 'utf8')
  }

  /** Installs the newest version. Resolves to { ok } or { ok: false, reason }. */
  async install() {
    if (this.busy) return { ok: false, reason: 'busy' }
    const info = this.state.latest
    if (!this.state.available || !info?.zip) return { ok: false, reason: 'nothing' }
    if (this.isGitCopy) return { ok: false, reason: 'git_copy' }
    const root = this.root
    const sys = this.ctx.system()
    const dir = path.join(root, '.update')
    const journalFile = path.join(dir, 'journal.json')
    const wasRunning = RUNNING.includes(sys.state.phase)
    const log = this.ctx.logs
    let journal = null
    const save = () => fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2))
    this.busy = true
    this.state.install = { step: 'download', progress: 0, version: info.version, error: null, rolledBack: null, startedAt: Date.now() }
    this.changed()
    log.launcher('info', 'update_started', { version: info.version, from: this.state.current || '-' }, `Updating ${this.state.current || '(unknown)'} -> ${info.version}.`)
    try {
      fs.rmSync(dir, { recursive: true, force: true }) // what an earlier try left
      fs.mkdirSync(dir, { recursive: true })
      // a) room for the package, its files and the old files
      const st = fs.statfsSync(root)
      if (st.bavail * st.bsize < (info.zip.size || 0) * 4 + 500 * 1024 ** 2) throw new UpdateError('no_space')
      // b) download, and check it is exactly the file GitHub made
      const zip = path.join(dir, info.zip.name)
      await this.download(info.zip, zip)
      if (info.sha) {
        this.step('verify')
        const want = (await this.text(info.sha)).trim().split(/\s+/)[0].toLowerCase()
        if (want !== (await sha256(zip))) throw new UpdateError('bad_checksum')
      }
      let exe = null
      if (info.exe && this.ctx.exePath()) {
        this.step('download_launcher', 0)
        exe = path.join(dir, 'launcher.exe')
        await this.download(info.exe, exe)
      }
      // c) unpack
      this.step('extract')
      const php = await sys.phpForCommands()
      if (!php) throw new UpdateError('no_php')
      const ex = await run(php, ['-r', EXTRACT, zip, path.join(dir, 'new')], { timeout: 900000 })
      if (!ex.out.endsWith('EXTRACTED')) throw new UpdateError('extract_failed', ex.out)
      fs.rmSync(zip, { force: true })
      const pkg = packageRoot(path.join(dir, 'new'))
      if (!pkg) throw new UpdateError('bad_package')
      if (!isWin) {
        for (const name of fs.readdirSync(path.join(pkg, 'start', 'macOS')).filter((n) => n.endsWith('.command'))) fs.chmodSync(path.join(pkg, 'start', 'macOS', name), 0o755)
      }
      // d) the system stops (MySQL keeps running: the backup needs it)
      this.step('stop')
      if (wasRunning) await sys.stop()
      this.step('backup')
      sys.php = php
      if (!(await portOpen(sys.dbPort))) {
        const m = await sys.startMysql()
        if (m.error) throw new UpdateError('no_mysql', m.detail || m.error)
      }
      const b = await sys.artisan('repo:backup', '--reason=before-update')
      const backup = (b.out.match(/(backup-[\w.-]+\.zip)/) || [])[1]
      if (b.code !== 0 || !backup) throw new UpdateError('backup_failed', b.out)
      log.launcher('ok', 'update_backup', { file: backup }, `Backup before the update: ${backup}`)
      // e) the files
      journal = { from: this.state.current, to: info.version, backup, pkg, oldDir: path.join(dir, 'old'), entries: [], phase: 'swap' }
      save()
      this.step('swap')
      await swapIn(root, journal, save)
      // f) the database and the caches, with the new files
      journal.phase = 'migrate'
      save()
      this.step('migrate')
      await sys.artisan('optimize:clear')
      const m = await sys.artisan('migrate', '--force')
      if (m.code !== 0) throw new UpdateError('migrate_failed', m.out)
      await sys.artisan('config:cache')
      await sys.artisan('route:cache')
      // g) the system starts with the new version
      journal.phase = 'start'
      save()
      this.step('start')
      await sys.start({ reason: 'update' })
      if (!['running', 'problem'].includes(sys.state.phase)) throw new UpdateError('start_failed')
      // h) done: the old files go
      fs.rmSync(journalFile, { force: true })
      journal = null
      this.step('cleanup')
      await remove(path.join(dir, 'old'), path.join(dir, 'trash')).catch(() => {})
      const launcherNote = exe ? this.replaceExe(exe) : null
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      this.state.current = readVersion(root)
      this.state.available = false
      this.state.install = { ...this.state.install, step: 'done', progress: null, launcher: launcherNote }
      log.launcher('ok', 'update_done', { version: info.version }, `Updated to ${info.version}.`)
      return { ok: true }
    } catch (e) {
      const code = e.code || 'failed'
      log.launcher('error', `update_${code}`, { version: info.version }, `The update stopped: ${code}`, e.detail || e.stack)
      this.state.install = { ...this.state.install, error: code, progress: null }
      if (journal) await this.rollback(journal)
      else {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
        if (wasRunning && !RUNNING.includes(sys.state.phase)) await sys.start({ reason: 'update_failed' })
      }
      this.state.install = { ...this.state.install, step: 'failed' }
      return { ok: false, reason: code }
    } finally {
      this.busy = false
      this.changed()
    }
  }

  /**
   * Back to the version before: its files, and its database from the backup made just before
   * (when the update had reached the database). Also used when the launcher opens after a crash
   * in the middle of an update (`start: false`: the launcher starts the system itself then).
   */
  async rollback(journal, { start = true } = {}) {
    const root = this.root
    const sys = this.ctx.system()
    const dir = path.join(root, '.update')
    const log = this.ctx.logs
    this.state.install = { ...this.state.install, step: 'rollback', progress: null }
    this.changed()
    if (RUNNING.includes(sys.state.phase)) await sys.stop()
    let ok = true
    try {
      await swapOut(root, journal, path.join(dir, 'trash'))
    } catch (e) {
      ok = false
      log.launcher('error', 'update_rollback_files_failed', { dir: journal.oldDir }, `Could not put all the old files back: they are in ${journal.oldDir}`, e.stack)
    }
    if (ok && ['migrate', 'start'].includes(journal.phase)) {
      sys.php = sys.php || (await sys.phpForCommands())
      if (!(await portOpen(sys.dbPort))) await sys.startMysql()
      const r = await sys.artisan('repo:restore', journal.backup, '--force')
      if (r.code === 0) log.launcher('ok', 'update_db_restored', { file: journal.backup }, `The database is back as it was before the update (${journal.backup}).`)
      else {
        ok = false
        log.launcher('error', 'update_db_restore_failed', { file: journal.backup }, `Could not restore the database from ${journal.backup}.`, r.out)
      }
    }
    if (ok) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      log.launcher('warn', 'update_rolled_back', { version: journal.from || '-' }, `Update undone: back to ${journal.from || 'the version before'}.`)
    }
    this.state.current = readVersion(root)
    this.state.install = { ...this.state.install, rolledBack: ok }
    this.changed()
    if (start) await sys.start({ reason: 'update_rollback' })
    return ok
  }

  /** An update the launcher could not finish (it was closed in the middle): undone when it opens. */
  async recover() {
    const file = path.join(this.root, '.update', 'journal.json')
    if (!fs.existsSync(file)) return false
    let journal
    try {
      journal = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return false
    }
    this.ctx.logs.launcher('warn', 'update_interrupted', { version: journal.to || '-' }, `An update to ${journal.to} was interrupted: undoing it.`)
    return this.rollback(journal, { start: false })
  }

  /**
   * The launcher's new exe: Windows lets a running program's file be renamed, not replaced, so
   * the old one is renamed and deleted the next time the launcher opens.
   */
  replaceExe(file) {
    const current = this.ctx.exePath()
    const old = path.join(path.dirname(current), 'Equipment Repository.old.exe')
    try {
      fs.rmSync(old, { force: true })
      fs.renameSync(current, old)
      fs.copyFileSync(file, current)
      this.ctx.logs.launcher('ok', 'update_launcher_next', {}, 'The new launcher is in place: it is used the next time the launcher opens.')
      return 'next_time'
    } catch (e) {
      if (!fs.existsSync(current) && fs.existsSync(old)) fs.renameSync(old, current)
      this.ctx.logs.launcher('warn', 'update_launcher_failed', {}, 'Could not replace the launcher: download the new one from the release by hand.', e.message)
      return 'failed'
    }
  }
}
