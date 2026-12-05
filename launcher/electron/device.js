// The computer while the system runs: it does not sleep, its screen stays on, closing the lid
// does nothing; and what could stop it is watched (charger, battery, disk, a restart Windows
// waits for, a wrong clock). Everything changed is put back when the system stops.
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import https from 'node:https'

const GB = 1024 ** 3
export const DISK_LOW = 5 * GB // free space under this: a warning
export const DISK_CRITICAL = 1 * GB // under this: an error (the database cannot grow)
export const BATTERY_LOW = 30 // percent, on battery
export const CLOCK_OFF = 2 * 60000 // more than this off: the clock is wrong
const TIME_SERVERS = ['time.apple.com', 'time.windows.com', 'pool.ntp.org']
const TIME_PAGES = ['https://www.apple.com/', 'https://www.microsoft.com/']

/* ---------------------------------------------------------------- the checks (pure, for tests) */

// An alert: `id` stays the same while it lasts (logged once when it comes and once when it is
// over), `k` names its text, which can change with it (on battery -> battery low).

export function diskAlert({ free, total }) {
  if (!(free >= 0) || !total || free >= DISK_LOW) return null
  return { id: 'disk_low', k: 'disk_low', level: free < DISK_CRITICAL ? 'error' : 'warn', p: { gb: (free / GB).toFixed(1) } }
}

export function powerAlert({ onBattery, percent }) {
  if (!onBattery) return null
  if (typeof percent === 'number' && percent <= BATTERY_LOW) return { id: 'battery', k: 'battery_low', level: 'error', p: { percent } }
  return { id: 'battery', k: 'on_battery', level: 'warn', p: { percent: typeof percent === 'number' ? percent : '?' } }
}

export function clockAlert(offset) {
  if (typeof offset !== 'number' || Math.abs(offset) < CLOCK_OFF) return null
  const minutes = Math.round(Math.abs(offset) / 60000)
  return { id: 'clock', k: offset > 0 ? 'clock_ahead' : 'clock_behind', level: 'warn', p: { minutes } }
}

/** macOS "pmset -g batt": on the charger or on battery, and the battery's percent (none on a Mac mini). */
export function parsePmsetBatt(out) {
  const m = String(out).match(/InternalBattery[^\n]*?\t(\d+)%;\s*([^;]+);/)
  return { onBattery: /'Battery Power'/.test(out), hasBattery: !!m, percent: m ? Number(m[1]) : null, charging: m ? /^(charging|charged|finishing charge|AC attached)/i.test(m[2].trim()) : null }
}

/** macOS "pmset -g": SleepDisabled is listed only when it is set. */
export const parseSleepDisabled = (out) => Number((String(out).match(/SleepDisabled\s+(\d)/) || [])[1] || 0)

/**
 * Windows "powercfg /query SCHEME_CURRENT SUB_BUTTONS LIDACTION": the last two 0x numbers are the
 * current values on the charger (AC) and on battery (DC), whatever the language of Windows.
 * 0 do nothing, 1 sleep, 2 hibernate, 3 shut down.
 */
export function parsePowercfgLid(out) {
  const values = [...String(out).matchAll(/0x([0-9a-f]{8})/gi)].map((m) => parseInt(m[1], 16))
  if (values.length < 2) return null
  const [ac, dc] = values.slice(-2)
  return ac <= 4 && dc <= 4 ? { ac, dc } : null
}

/** Windows' PowerStatus (System.Windows.Forms): { line, charge, percent 0-1 or 255 }. */
export function parseWinPower({ line, charge, percent } = {}) {
  const hasBattery = !/NoSystemBattery|Unknown/i.test(String(charge || 'Unknown'))
  const p = Number(percent)
  return { onBattery: line === 'Offline', hasBattery, percent: hasBattery && p >= 0 && p <= 1 ? Math.round(p * 100) : null, charging: hasBattery ? /Charging/i.test(charge) : null }
}

/* ---------------------------------------------------------------- the clock */

/** How far this computer's clock is from a time server (ms, + = ahead), or null. */
export function sntpOffset(host, timeout = 4000) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4')
    let sent = 0
    const done = (v) => {
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        /* closed */
      }
      resolve(v)
    }
    const timer = setTimeout(() => done(null), timeout)
    socket.on('error', () => done(null))
    socket.on('message', (buf) => {
      const received = Date.now()
      // stratum 0: the server says "do not ask me"
      if (buf.length < 48 || buf[1] === 0) return done(null)
      const seconds = buf.readUInt32BE(40)
      if (!seconds) return done(null)
      const server = (seconds - 2208988800 + buf.readUInt32BE(44) / 2 ** 32) * 1000
      done((sent + received) / 2 - server)
    })
    const ask = Buffer.alloc(48)
    ask[0] = 0x1b // version 3, a client asking
    sent = Date.now()
    socket.send(ask, 123, host, (e) => e && done(null))
  })
}

/** The same from a web page's Date header (when the network lets no time server through). */
function httpsOffset(url, timeout = 6000) {
  return new Promise((resolve) => {
    const sent = Date.now()
    const req = https.request(url, { method: 'HEAD', timeout }, (res) => {
      const received = Date.now()
      const date = Date.parse(res.headers.date || '')
      res.resume()
      // The header has whole seconds: compare with the middle of that second
      resolve(Number.isNaN(date) ? null : (sent + received) / 2 - (date + 500))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
    req.end()
  })
}

/** This computer's clock against the internet's (ms, + = ahead); null without internet. */
export async function clockOffset() {
  const first = (list) => list.find((v) => typeof v === 'number') ?? null
  const ntp = first(await Promise.all(TIME_SERVERS.map((h) => sntpOffset(h))))
  if (ntp !== null) return ntp
  return first(await Promise.all(TIME_PAGES.map((u) => httpsOffset(u))))
}

/* ---------------------------------------------------------------- the device */

const IDLE = () => ({ active: false, sleep: 'off', screen: false, lid: 'off', power: null, disk: null, updates: null, clock: null, alerts: [], checkedAt: null })

export class Device extends EventEmitter {
  /**
   * platform: power(), lidGet(), lidSet(value, { ask }), lidReady(), lidAllow(prompt), updatesPending()
   * keepAwake: { start(type) -> id, stop(id) } (Electron's powerSaveBlocker)
   * settings(): the launcher's settings; save(patch) keeps lidSaved, so a crash cannot lose it
   */
  constructor({ platform, keepAwake, settings, save, logs, diskPath, clock = clockOffset }) {
    super()
    Object.assign(this, { platform, keepAwake, settings, save, logs, diskPath, clock })
    this.blocker = null
    this.timers = []
    this.gen = 0 // a check started before a stop is not shown after it
    this.queue = Promise.resolve()
    this.shown = new Map() // alerts already in the log: id -> text/level
    this.state = IDLE()
  }

  changed() {
    this.emit('change', this.state)
  }

  /** One change at a time (a start and a saved setting at once). */
  serial(fn) {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => {})
    return next
  }

  /**
   * The system starts (or a setting changed): keep the computer awake, the lid does nothing, start
   * watching. `interactive`: someone is there to answer macOS's or Windows' question.
   */
  apply({ interactive }) {
    return this.serial(async () => {
      const s = this.settings()
      const first = !this.state.active
      this.state.active = true
      // a) no sleep (and the screen on, if chosen): Windows and macOS drop it if the launcher closes
      if (this.blocker !== null) this.keepAwake.stop(this.blocker)
      this.blocker = null
      if (s.preventSleep || s.keepScreenOn) this.blocker = this.keepAwake.start(s.keepScreenOn ? 'prevent-display-sleep' : 'prevent-app-suspension')
      this.state.sleep = this.blocker !== null ? 'on' : 'off'
      this.state.screen = this.blocker !== null && !!s.keepScreenOn
      // b) the lid
      if (s.lidNoSleep) this.state.lid = await this.applyLid({ interactive })
      else {
        await this.restoreLid({ ask: interactive })
        this.state.lid = 'off'
      }
      this.changed()
      if (first) {
        // Checked in the background: looking up the time can take seconds without internet
        this.check({ clock: true, updates: true }).catch(() => {})
        this.watch()
      }
      return { sleep: this.state.sleep, screen: this.state.screen, lid: this.state.lid }
    })
  }

  async applyLid({ interactive }) {
    if (!(await this.platform.lidReady())) {
      if (!interactive) return 'need_permission' // at boot nobody can type the password
      if (!(await this.platform.lidAllow(LID_PROMPT[this.settings().lang] || LID_PROMPT.ar))) return 'declined'
    }
    // What it was before: kept in the settings, so it is put back even after a crash
    if (!this.settings().lidSaved) {
      const before = await this.platform.lidGet()
      if (!before) return 'unsupported'
      this.save({ lidSaved: before })
    }
    return (await this.platform.lidSet('stay_on', { ask: interactive })) ? 'on' : 'failed'
  }

  /** The lid, asked by hand (the "Allow" button after a start at boot). */
  allowLid() {
    return this.serial(async () => {
      if (!this.state.active) return 'off'
      this.state.lid = await this.applyLid({ interactive: true })
      this.changed()
      return this.state.lid
    })
  }

  /** The system stopped: everything back as it was. */
  restore() {
    return this.serial(async () => {
      this.gen++
      this.stopWatching()
      if (this.blocker !== null) this.keepAwake.stop(this.blocker)
      this.blocker = null
      await this.restoreLid({ ask: true })
      this.shown.clear()
      this.state = IDLE()
      this.changed()
    })
  }

  /** Puts the lid setting back (also when the launcher opens after a crash). */
  async restoreLid({ ask = false } = {}) {
    const saved = this.settings().lidSaved
    if (!saved) return true
    const ok = await this.platform.lidSet(saved, { ask })
    if (ok) this.save({ lidSaved: null })
    else this.logs.launcher('warn', 'dev_lid_restore_failed', {}, 'Could not put the lid setting back; it is tried again next time.')
    return ok
  }

  watch() {
    this.stopWatching()
    let n = 0
    this.timers.push(
      setInterval(() => {
        n++
        // power and disk each minute, Windows updates every 30 minutes, the clock every 6 hours
        this.check({ updates: n % 30 === 0, clock: n % 360 === 0 }).catch(() => {})
      }, 60000),
    )
  }

  stopWatching() {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  async check({ clock = false, updates = false } = {}) {
    const gen = this.gen
    const power = await this.platform.power().catch(() => null)
    let disk = null
    try {
      const st = fs.statfsSync(this.diskPath)
      disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize }
    } catch {
      disk = null
    }
    const pending = updates ? await this.platform.updatesPending().catch(() => null) : undefined
    const offset = clock ? await this.clock().catch(() => null) : undefined
    if (gen !== this.gen || !this.state.active) return [] // stopped meanwhile
    const st = this.state
    st.power = power
    st.disk = disk
    if (pending !== undefined) st.updates = pending
    if (offset !== undefined) st.clock = offset === null ? { known: false } : { known: true, offset: Math.round(offset) }
    st.checkedAt = Date.now()
    st.alerts = [
      power && powerAlert(power),
      disk && diskAlert(disk),
      st.updates ? { id: 'update_restart', k: 'update_restart', level: 'warn', p: {} } : null,
      st.clock?.known ? clockAlert(st.clock.offset) : null,
    ].filter(Boolean)
    this.logChanges(st.alerts)
    this.changed()
    return st.alerts
  }

  /** Each alert once in the log when it comes (or changes), and once when it is over. */
  logChanges(alerts) {
    const now = new Set(alerts.map((a) => a.id))
    for (const a of alerts) {
      const seen = `${a.k}/${a.level}`
      if (this.shown.get(a.id) === seen) continue
      this.shown.set(a.id, seen)
      this.logs.launcher(a.level, `dev_${a.k}`, a.p, `Device: ${a.k} ${JSON.stringify(a.p)}`)
    }
    for (const id of this.shown.keys()) {
      if (now.has(id)) continue
      this.shown.delete(id)
      this.logs.launcher('ok', `dev_${id}_gone`, {}, `Device: ${id} is over.`)
    }
  }
}

/** What macOS shows above its password box when the launcher asks for the lid. */
export const LID_PROMPT = {
  ar: 'تطلب لوحة تشغيل النظام كلمة سر الجهاز مرة واحدة فقط، ليبقى الجهاز يعمل عند إغلاق الغطاء ما دام النظام يعمل.',
  en: 'The launcher asks for your password once, so this Mac keeps working with its lid closed while the system runs.',
}
