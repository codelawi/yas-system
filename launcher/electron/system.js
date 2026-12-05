// Starts, watches and stops the system: the same steps as the start scripts (start/windows/start.ps1,
// start/macOS/START.command), each with its own status, and the parts that keep running (MySQL,
// Apache, the system, the print station) watched and restarted when they stop by themselves.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { caThumbprint, certNames, ensureCertificate } from './cert.js'
import { apacheDate, deleteOldFiles, laravelDate, parseApache, parseLaravel, parseMysql, trimOldLines } from './logs.js'
import { NameAnnouncer } from './mdns.js'
import { setStationPrinter } from './station.js'
import { HOTSPOT_ID, HOTSPOT_IP, choiceOf, connectedNetworks, findChosen, mainNetwork, networksKey, subnetOf } from './network.js'
import { isWin, killTree, newAppKey, portOpen, readEnv, request, run, sleep, urlOk, waitFor, writeEnv } from './proc.js'
import { newHotspotPassword, testDataDir } from './settings.js'
import * as mac from './steps/mac.js'
import * as win from './steps/win.js'

export const platform = isWin ? win : mac

export const NAME = 'repo' // network name: https://repo.local (the launcher answers for it)
// The hotspot is Windows' own (Mobile hotspot): no such step on a Mac. It comes before the
// network: when the system runs on it, it must be open before the network is looked for.
export const STEPS = ['php', 'env', 'device', ...(isWin ? ['hotspot'] : []), 'network', 'name', 'mysql', 'cert', 'firewall', 'apache', 'database', 'app', 'check', 'station']
export const PARTS = ['mysql', 'apache', 'app', 'station']
const RESTARTS = 3 // a part that stops by itself is started again this many times...
const RESTART_WINDOW = 10 * 60000 // ...within 10 minutes, then left stopped with its error
const NETWORK_WAIT = 60 // seconds to wait for the chosen network at a start (Wi-Fi comes late after boot)
const NOWHERE = '-' // no interface has this name: while the chosen network is away, repo.local is told to nobody
const STATION_ARGS = ['--kiosk-printing', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']

class StopStart extends Error {}

/** Windows always uses XAMPP's Apache on 80 and 443: the ports in the settings are for a Mac. */
export function effectiveSettings(settings) {
  return isWin ? { ...settings, httpPort: 80, httpsPort: 443 } : settings
}

const portSuffix = (port, def) => (port === def ? '' : `:${port}`)

export class System extends EventEmitter {
  constructor({ root, settings, logs, onSettings, device = null }) {
    super()
    this.logs = logs
    // The computer itself: no sleep while the system runs, and its alerts (device.js)
    this.device = device
    device?.on('change', (s) => {
      this.state.device = s
      this.emitState()
    })
    this.onSettings = onSettings // saves a setting the system changes itself (trustAskedFor)
    this.child = null
    this.timers = []
    this.setRoot(root, settings)
    // Answers phones asking for repo.local, on the chosen network only
    this.announcer = new NameAnnouncer({ name: `${NAME}.local`, chosen: () => this.chosen()?.id ?? NOWHERE })
    this.announcer.on('problem', (e) => this.logs.launcher('warn', 'name_problem', { error: e.message }, `repo.local announcer: ${e.message}`))
    this.state = {
      phase: 'stopped', // stopped, starting, running, problem, stopping, failed
      steps: STEPS.map((id) => ({ id, status: 'pending' })),
      parts: Object.fromEntries(PARTS.map((p) => [p, { status: 'stopped', restarts: 0 }])),
      notices: [],
      info: {},
      device: device?.state || null,
      startedAt: null,
    }
  }

  setRoot(root, settings) {
    this.root = root
    this.settings = effectiveSettings(settings)
    const app = root ? path.join(root, 'backend') : null
    this.ctx = {
      root,
      app,
      // the same as START.command, so either stops the other's copy
      runDir: testDataDir() ? path.join(testDataDir(), 'mac-server') : app && path.join(app, 'storage', 'logs', 'mac-server'),
      httpsDir: app && path.join(app, 'storage', 'https'),
      xampp: settings.xamppPath || platform.defaultXampp,
      settings: this.settings,
      name: NAME,
      // The subnet Apache lets in (the chosen network's), besides this computer itself
      access: () => this.access || null,
      note: (level, k, p, text, detail) => this.note(level, k, p, text, detail),
    }
  }

  /* ---------------------------------------------------------------- state */

  emitState() {
    if (this.pendingEmit) return
    this.pendingEmit = true
    setImmediate(() => {
      this.pendingEmit = false
      this.emit('state', this.getState())
    })
  }

  getState() {
    return JSON.parse(JSON.stringify(this.state))
  }

  setPhase(phase) {
    this.state.phase = phase
    this.emitState()
  }

  setPart(part, status, extra = {}) {
    Object.assign(this.state.parts[part], { status, ...extra })
    this.emitState()
  }

  /** A message of the current step (shown under it, and in the log). */
  say(step, level, k, p, text, detail) {
    step.status = level === 'info' ? step.status : level
    step.k = k
    step.p = p
    this.logs.launcher(level === 'skipped' ? 'info' : level, k, p, text, detail)
    this.emitState()
  }

  /** Something to know about this start (a warning, or a question macOS / Windows will ask). */
  note(level, k, p = {}, text = k, detail) {
    this.state.notices.push({ level, k, p })
    this.logs.launcher(level, k, p, text, detail)
    this.emitState()
  }

  get dbPort() {
    return Number(readEnv(path.join(this.ctx.app, '.env')).DB_PORT) || 3306
  }

  /* ---------------------------------------------------------------- PHP */

  /** PHP 8.3 or newer with the extensions the system needs: from the settings, or found. */
  async findPhp() {
    const tried = []
    const list = this.settings.phpPath ? [this.settings.phpPath] : platform.phpCandidates()
    for (const file of new Set(list.filter(Boolean))) {
      if (!fs.existsSync(file)) continue
      const { code, out } = await run(file, ['-r', 'echo PHP_VERSION, "|", version_compare(PHP_VERSION, "8.3.0", ">=") ? 1 : 0, "|", implode(",", array_filter(["pdo_mysql", "mbstring", "zip", "fileinfo", "openssl"], fn ($e) => ! extension_loaded($e))), "|", php_ini_loaded_file() ?: "";'], { timeout: 20000 })
      const [version, newEnough, missing, ini] = out.split('|')
      if (code !== 0 || !version) continue
      if (newEnough !== '1') {
        tried.push(`${file} (PHP ${version})`)
        continue
      }
      return { file, version, missing: missing ? missing.split(',') : [], ini }
    }
    return { tried }
  }

  /** The PHP to run artisan with, outside a start (checking a PIN, saving settings). */
  async phpForCommands() {
    if (this.php) return this.php
    const found = await this.findPhp()
    return found.file && !found.missing.length ? found.file : null
  }

  artisan(...args) {
    return run(this.php, ['artisan', ...args, '--no-interaction'], { cwd: this.ctx.app, timeout: 300000 })
  }

  /** An artisan command outside a start (backups, restore): PHP is looked for when needed. */
  async command(...args) {
    const php = await this.phpForCommands()
    if (!php) return { code: -1, out: 'no_php', error: 'no_php' }
    return run(php, ['artisan', ...args, '--no-interaction'], { cwd: this.ctx.app, timeout: 900000 })
  }

  /* ---------------------------------------------------------------- backups (the system's own: repo:backup) */

  async backups() {
    if (!(await portOpen(this.dbPort))) return { error: 'no_mysql' }
    const r = await this.command('repo:backups')
    if (r.error) return { error: r.error }
    try {
      return JSON.parse(r.out.slice(r.out.indexOf('{')))
    } catch {
      return { error: 'failed', detail: r.out }
    }
  }

  async backupNow(reason = 'launcher') {
    if (!(await portOpen(this.dbPort))) return { error: 'no_mysql' }
    const r = await this.command('repo:backup', `--reason=${reason}`)
    const file = (r.out.match(/(backup-[\w.-]+\.zip)/) || [])[1]
    if (r.code !== 0 || !file) {
      this.logs.launcher('error', 'backup_failed', {}, 'The backup failed.', r.out)
      return { error: r.error || 'failed' }
    }
    this.logs.launcher('ok', 'backup_made', { file }, `Backup made: ${file}`)
    return { file }
  }

  /**
   * Puts a backup's data back (a backup of the data as it is now is made first). The system's web
   * server stops meanwhile, so no phone writes into a half-restored database.
   */
  async restore(file) {
    if (!(await portOpen(this.dbPort))) return { error: 'no_mysql' }
    const up = ['running', 'problem'].includes(this.state.phase) && this.child
    if (up) {
      const child = this.child
      this.child = null
      this.setPart('app', 'restarting')
      await killTree(child.pid)
    }
    this.logs.launcher('info', 'restore_started', { file: path.basename(file) }, `Restoring ${file}...`)
    const r = await this.command('repo:restore', file, '--force')
    const safety = (r.out.match(/in (backup-[\w.-]+\.zip)/) || [])[1] || ''
    if (r.code === 0) this.logs.launcher('ok', 'restore_done', { file: path.basename(file), safety }, `Restored ${file}. The data from before is in ${safety}.`)
    else this.logs.launcher('error', 'restore_failed', { file: path.basename(file) }, `Could not restore ${file}.`, r.out)
    if (up) {
      const again = await this.startApp()
      if (again.error) this.setPhase('problem')
    }
    return r.code === 0 ? { ok: true, safety } : { error: r.error || 'failed', detail: r.out.slice(-2000) }
  }

  /* ---------------------------------------------------------------- starting */

  async start({ reason = 'button' } = {}) {
    if (['starting', 'running', 'problem', 'stopping'].includes(this.state.phase)) return
    if (!this.root) return
    this.state.steps = STEPS.map((id) => ({ id, status: 'pending' }))
    this.state.notices = []
    for (const p of PARTS) this.state.parts[p] = { status: 'stopped', restarts: 0, history: [] }
    this.interactive = reason !== 'boot' // at boot nobody is there to answer Windows' or macOS's questions
    this.setPhase('starting')
    this.logs.launcher('info', 'starting', { reason }, `Starting the system (${reason}).`)
    try {
      for (const id of STEPS) {
        const step = this.state.steps.find((s) => s.id === id)
        step.status = 'running'
        this.emitState()
        try {
          await this[`step_${id}`](step)
        } catch (e) {
          if (e instanceof StopStart) throw e
          this.say(step, 'error', 'unexpected', { message: e.message }, `Unexpected error: ${e.message}`, e.stack)
        }
        if (step.status === 'running') step.status = 'ok'
        if (step.status === 'error') throw new StopStart()
      }
    } catch (e) {
      if (!(e instanceof StopStart)) throw e
      this.state.steps.filter((s) => s.status === 'pending').forEach((s) => { s.status = 'skipped' })
      this.logs.launcher('error', 'start_failed', {}, 'The system did not start: see the step in red.')
      await this.device?.restore()
      this.setPhase('failed')
      return
    }
    this.state.startedAt = Date.now()
    this.logs.launcher('ok', 'started', {}, 'The system runs.')
    this.setPhase('running')
    this.watch()
  }

  async step_php(step) {
    const found = await this.findPhp()
    if (!found.file) {
      return this.say(step, 'error', 'php_missing', { tried: found.tried.join(', ') }, 'PHP 8.3 or newer not found.', found.tried.length ? `Too old: ${found.tried.join(', ')}` : '')
    }
    if (found.missing.length) {
      return this.say(step, 'error', 'php_ext_missing', { ext: found.missing.join(', '), ini: found.ini || '-' }, `PHP extensions missing: ${found.missing.join(', ')} (php.ini: ${found.ini || 'none'}).`)
    }
    this.php = found.file
    this.state.info.php = found.file
    this.state.info.phpVersion = found.version
    // The system's PHP packages: in the full package from the Releases page, not in a copy of the code
    if (!fs.existsSync(path.join(this.ctx.app, 'vendor', 'autoload.php'))) {
      const folder = path.dirname(this.ctx.app)
      return this.say(step, 'error', 'vendor_missing', { folder }, `No PHP packages (backend/vendor) in ${folder}: a copy of the code, not the full system package.`)
    }
    this.say(step, 'ok', 'php_found', { path: found.file, version: found.version }, `${found.file} (PHP ${found.version})`)
  }

  async step_env(step) {
    const env = path.join(this.ctx.app, '.env')
    if (!fs.existsSync(env)) return this.say(step, 'error', 'env_missing', {}, 'backend/.env is missing: run the first-time setup.')
    if (!readEnv(env).APP_KEY) {
      // Made once and kept afterwards: a key already there is never replaced. Written here rather
      // than by `artisan key:generate`, which reports success when it cannot find the line to change.
      try {
        writeEnv(env, { APP_KEY: newAppKey() }, { raw: true })
      } catch (e) {
        return this.say(step, 'error', 'app_key_failed', {}, 'Could not create APP_KEY in backend/.env.', String(e.message || e))
      }
      this.note('ok', 'app_key_made', {}, 'Created APP_KEY in backend/.env.')
    }
    // Settings saved in the cache (setup.bat / update.bat): made again, so .env changes count
    if (fs.existsSync(path.join(this.ctx.app, 'bootstrap', 'cache', 'config.php'))) {
      const { code, out } = await this.artisan('config:cache')
      if (code !== 0) this.note('warn', 'config_cache_failed', {}, 'Could not refresh the settings cache.', out)
    }
    this.cleanLogs()
    this.say(step, 'ok', 'env_ok', {}, 'backend/.env is ready.')
  }

  /** No sleep, the screen on and the lid doing nothing while the system runs (all put back on stop). */
  async step_device(step) {
    if (!this.device) return this.say(step, 'skipped', 'dev_off', {}, 'Sleep is left as it is.')
    if (!isWin && this.interactive && this.settings.lidNoSleep && !(await platform.lidReady())) {
      this.note('info', 'dev_lid_asking', {}, 'macOS asks for the Mac password once, so closing the lid does not stop the system.')
    }
    const r = await this.device.apply({ interactive: this.interactive })
    if (r.lid === 'need_permission') return this.say(step, 'warn', 'dev_lid_need_permission', {}, 'Closing the lid would put the computer to sleep: press "Allow" in the Device card (the Mac password is asked once).')
    if (r.lid === 'declined') return this.say(step, 'warn', 'dev_lid_declined', {}, 'The password was not given: closing the lid puts the computer to sleep.')
    if (r.lid === 'failed') return this.say(step, 'warn', 'dev_lid_failed', {}, 'Could not change what closing the lid does.')
    if (r.sleep === 'off' && r.lid !== 'on') return this.say(step, 'skipped', 'dev_off', {}, 'Sleep is left as it is (settings).')
    const k = r.sleep === 'off' ? 'dev_ok_lid' : r.lid === 'on' ? (r.screen ? 'dev_ok_all' : 'dev_ok_lid_sleep') : r.screen ? 'dev_ok_screen' : 'dev_ok_sleep'
    this.say(step, 'ok', k, {}, `The computer stays awake while the system runs (sleep ${r.sleep}, screen ${r.screen ? 'on' : 'as usual'}, lid ${r.lid}).`)
  }

  /** Logs older than 30 days: the launcher's own files, and the start of laravel.log and the Mac's Apache log. */
  cleanLogs() {
    const removed = deleteOldFiles(path.join(this.ctx.app, 'storage', 'logs', 'launcher'))
    let trimmed = trimOldLines(path.join(this.ctx.app, 'storage', 'logs', 'laravel.log'), laravelDate)
    if (!isWin) trimmed += trimOldLines(path.join(this.ctx.runDir, 'apache-error.log'), apacheDate)
    if (removed || trimmed) this.logs.launcher('info', 'logs_cleaned', { files: removed, mb: (trimmed / 1048576).toFixed(1) }, `Old logs cleaned: ${removed} files, ${(trimmed / 1048576).toFixed(1)} MB.`)
  }

  /**
   * The network the system runs on: the one picked next to Start (the best one is picked the first
   * time). Waited for a minute if it is not connected yet; then the start stops and asks for another.
   */
  async step_network(step) {
    const net = await platform.networkInfo()
    this.state.info.pcName = net.pcName
    this.pcName = net.pcName
    await this.readNetworks({ names: true })
    await platform.stopOldCopies(this.ctx)
    if (!this.settings.network) {
      if (!this.networks.length) {
        this.say(step, 'info', 'net_waiting_any', {}, 'Not connected to any network: waiting a minute for one.')
        await waitFor(async () => (await this.readNetworks()).length > 0, NETWORK_WAIT, { every: 2000 })
        if (!this.networks.length) return this.say(step, 'error', 'net_no_network', {}, 'Not connected to any network: the system did not start.')
        await this.readNetworks({ names: true })
      }
      const best = mainNetwork(this.networks, '')
      this.onSettings({ network: choiceOf(best, isWin), networkName: best.name })
    }
    const name = this.networkLabel()
    if (!this.chosen()) {
      this.say(step, 'info', 'net_waiting', { name }, `The chosen network (${name}) is not connected: waiting a minute for it.`)
      await waitFor(
        async () => {
          await this.readNetworks()
          return !!this.chosen()
        },
        NETWORK_WAIT,
        { every: 2000 },
      )
      if (!this.chosen()) return this.say(step, 'error', 'net_chosen_missing', { name }, `The chosen network (${name}) is not connected: the system did not start. Connect to it or pick another network.`)
      await this.readNetworks({ names: true })
    }
    const chosen = this.chosen()
    if (chosen.name && chosen.name !== this.settings.networkName) this.onSettings({ networkName: chosen.name })
    this.access = subnetOf(chosen)
    this.chosenAway = false
    this.say(step, 'ok', 'net_main', { name: chosen.name, ip: chosen.ip }, `Network: ${chosen.name}, address ${chosen.ip}; only devices on ${this.access} (and this computer) reach the system.`)
  }

  /** The chosen network while it is connected, or null. */
  chosen() {
    return findChosen(this.networks || [], this.settings.network)
  }

  /** The name to show for a network of the list (the chosen one by default). */
  networkLabel(choice = this.settings.network) {
    if (choice === HOTSPOT_ID) return this.settings.hotspotSsid || NAME
    const n = (this.networks || []).find((x) => x.id === choice)
    return n?.name || (choice === this.settings.network && this.settings.networkName) || choice
  }

  /** Looks at the connected networks again (with their names: a slower look). */
  async readNetworks({ names = false } = {}) {
    const list = connectedNetworks()
    if (names || !this.networkNames) this.networkNames = await platform.networkNames().catch(() => new Map())
    this.networks = list.map((n) => ({ ...n, ...(this.networkNames.get(n.id) || { name: n.id, kind: 'other' }) }))
    for (const n of this.networks) {
      if (n.ip !== HOTSPOT_IP) continue
      n.kind = 'hotspot'
      if (isWin) n.name = this.settings.hotspotSsid || NAME // rather than "Local Area Connection* 10"
    }
    this.networksKey = networksKey(list)
    // The chosen network; nothing chosen yet: the one that would be suggested
    const main = this.settings.network ? this.chosen() : mainNetwork(this.networks, '')
    Object.assign(this.state.info, {
      networks: this.networks.map(({ id, ip, name, kind }) => ({ id, choice: choiceOf({ id, ip }, isWin), ip, name, kind })),
      suggested: choiceOf(mainNetwork(this.networks, ''), isWin),
      main: main && { id: main.id, ip: main.ip, name: main.name, kind: main.kind },
      ip: main?.ip || null,
      ips: list.map((n) => n.ip),
    })
    this.emitState()
    return this.networks
  }

  /* ---------------------------------------------------------------- this computer's hotspot (Windows) */

  hotspotConfig() {
    let password = this.settings.hotspotPassword
    if (!password) {
      password = newHotspotPassword()
      this.onSettings({ hotspotPassword: password })
    }
    return { ssid: this.settings.hotspotSsid || NAME, password }
  }

  /** Opened when the system runs on it (picked next to Start); tried for a minute (it needs a connection to share). */
  async step_hotspot(step) {
    if (this.settings.network !== HOTSPOT_ID) {
      const st = await platform.hotspotStatus()
      this.state.info.hotspot = st
      return this.say(step, 'skipped', st.state === 'On' ? 'hotspot_on_by_hand' : 'hotspot_off', {}, 'The hotspot is not opened: the system runs on another network.')
    }
    let r = await this.hotspotOn()
    const failed = (x) => x.error || x.result !== 'Success'
    if (failed(r) && r.error !== 'unsupported') {
      this.say(step, 'info', 'hotspot_retrying', {}, 'The hotspot did not open: trying again for a minute.')
      const until = Date.now() + NETWORK_WAIT * 1000
      while (failed(r) && Date.now() < until) {
        await sleep(10000)
        r = await this.hotspotOn()
      }
    }
    if (failed(r)) return this.say(step, 'error', `hotspot_${r.error || 'failed'}`, { status: r.result || r.error || '', message: r.message || '' }, `The hotspot did not start: ${r.error || r.result} ${r.message || ''}`)
    this.say(step, 'ok', 'hotspot_ok', { ssid: r.ssid }, `Hotspot on: ${r.ssid}`)
  }

  /** Turns this computer's hotspot on, and waits for its address (192.168.137.1). */
  async hotspotOn() {
    const r = await platform.hotspotOn(this.hotspotConfig())
    this.state.info.hotspot = r
    if (r.error || r.result !== 'Success') return r
    this.hotspotOurs = true // turned off again when the system stops
    await waitFor(async () => connectedNetworks().some((n) => n.ip === HOTSPOT_IP), 20)
    await this.readNetworks({ names: true })
    return r
  }

  async hotspotOff() {
    this.hotspotOurs = false
    const r = await platform.hotspotOff()
    this.state.info.hotspot = r
    this.emitState()
    return r
  }

  /* ---------------------------------------------------------------- repo.local */

  async step_name(step) {
    const host = `${NAME}.local`
    const announced = await this.announcer.start()
    this.state.info.nameAnnounced = announced || this.pcName === NAME
    if (announced) return this.say(step, 'ok', 'name_ok', { host }, `Phones find ${host} (announced by the launcher).`)
    if (this.pcName === NAME) return this.say(step, 'ok', 'name_by_pc', { host }, `This computer is called ${NAME}: it announces ${host} itself.`)
    this.say(step, 'warn', 'name_failed', { host, name: NAME }, `Could not announce ${host} (UDP port 5353 is held by another program).`)
  }

  get nameAnnounced() {
    return this.announcer.running || this.pcName === NAME
  }

  /** The connected networks changed (a hotspot came or went, a new address). */
  async networkChanged() {
    const before = this.state.info.ip
    await this.readNetworks({ names: true })
    this.announcer.refresh()
    this.announcer.announce()
    const { ips, ip } = this.state.info
    this.logs.launcher('info', 'net_changed', { ips: ips.join(', ') || '-' }, `The networks changed: ${ips.join(', ') || 'none'}`)
    const chosen = this.chosen()
    const name = this.networkLabel()
    if (!chosen) {
      if (!this.chosenAway) this.logs.launcher('warn', 'net_chosen_lost', { name }, `The system's network (${name}) is gone: phones cannot reach the system until it is back.`)
      this.chosenAway = true
      return
    }
    if (this.chosenAway) this.logs.launcher('ok', 'net_chosen_back', { name, ip: chosen.ip }, `The system's network (${name}) is back: ${chosen.ip}`)
    this.chosenAway = false
    // A new subnet (another address from the router): Apache lets the new one in
    const access = subnetOf(chosen)
    const accessChanged = access !== this.access
    if (accessChanged) {
      this.access = access
      this.logs.launcher('info', 'net_access_changed', { name, subnet: access }, `The network ${name} is now ${access}: Apache lets it in.`)
    }
    let restarted = false
    if (ip && ip !== before) {
      this.logs.launcher('ok', 'net_main', { name: chosen.name, ip }, `Network: ${chosen.name}, address ${ip}`)
      restarted = await this.renewCertificate()
    }
    if (accessChanged && !restarted) await this.restartPart('apache', 'network', { byHand: true })
  }

  /** A certificate for the new address (phones that use the address instead of repo.local). True when Apache was restarted. */
  async renewCertificate() {
    const openssl = platform.opensslPath(this.ctx)
    if (!openssl || !this.cert) return false
    const names = certNames({ name: NAME, pcName: this.pcName, ips: this.state.info.ips })
    let made
    try {
      made = await ensureCertificate({ httpsDir: this.ctx.httpsDir, openssl, names, mainIp: this.state.info.ip, name: NAME })
    } catch (e) {
      this.logs.launcher('warn', 'cert_failed', {}, 'Could not make the https certificate.', e.message)
      return false
    }
    if (!made.newCert) return false
    this.cert = made
    this.logs.launcher('ok', 'cert_renewed', { ip: this.state.info.ip }, `New https certificate for ${this.state.info.ip}: Apache starts again to use it.`)
    await this.restartPart('apache', 'new_cert', { byHand: true })
    return true
  }

  async step_mysql(step) {
    const ok = await this.startMysql()
    if (ok.error) return this.say(step, 'error', `mysql_${ok.error}`, { port: this.dbPort }, `MySQL: ${ok.error}`, ok.detail)
    this.say(step, 'ok', ok.already ? 'mysql_already' : 'mysql_started', { port: this.dbPort }, ok.already ? 'MySQL already runs.' : 'MySQL started.')
  }

  async startMysql() {
    const port = this.dbPort
    this.setPart('mysql', 'starting')
    if (await portOpen(port)) {
      this.setPart('mysql', 'running')
      return { already: true }
    }
    const r = await platform.startMysql(this.ctx, port)
    this.setPart('mysql', r.error ? 'failed' : 'running', { error: r.error || null })
    return r
  }

  async step_cert(step) {
    const openssl = platform.opensslPath(this.ctx)
    if (!openssl) return this.say(step, 'error', 'cert_no_openssl', {}, 'openssl not found.')
    const names = certNames({ name: NAME, pcName: this.pcName, ips: this.state.info.ips })
    let made
    try {
      made = await ensureCertificate({ httpsDir: this.ctx.httpsDir, openssl, names, mainIp: this.state.info.ip, name: NAME })
    } catch (e) {
      return this.say(step, 'error', 'cert_failed', {}, 'Could not make the https certificate.', e.message)
    }
    this.cert = made
    // Phones download the authority from http://repo.local/repo-ca.crt (a button on the "Work offline" page)
    fs.copyFileSync(made.files.caCrt, path.join(this.ctx.app, 'public', 'repo-ca.crt'))
    if (made.newCa) this.note('ok', 'cert_new_ca', {}, 'Created the certificate authority (phones install it once).')
    // This computer's own browser trusts it too; asked once per authority, not at every start
    const thumb = caThumbprint(made.files.caCrt)
    const ask = this.settings.trustAskedFor !== thumb
    const trust = await platform.trustCa(this.ctx, made.files.caCrt, ask, thumb)
    if (ask) this.onSettings({ trustAskedFor: thumb })
    this.state.info.certTrusted = trust === 'trusted'
    if (trust !== 'trusted') this.note('warn', 'cert_not_trusted', {}, 'This computer does not trust the certificate (its browser warns; phones that installed it do not).')
    if (made.newCert) this.say(step, 'ok', 'cert_new', { names: names.map((n) => n.split(':')[1]).join(' ') }, `New certificate for: ${names.join(' ')}`)
    else this.say(step, 'ok', 'cert_ok', { host: `${NAME}.local` }, `The certificate already covers ${NAME}.local and this computer's addresses.`)
  }

  async step_firewall(step) {
    const apache = isWin ? null : platform.apacheBinary?.(this.ctx)
    const r = await platform.firewall(this.ctx, { ask: this.interactive, apps: [apache, process.execPath] })
    if (r === 'off') return this.say(step, 'skipped', 'firewall_off', {}, 'The firewall is off: nothing to open.')
    if (r === 'block_all') return this.say(step, 'warn', 'firewall_block_all', {}, 'The firewall blocks every incoming connection: phones cannot reach the system.')
    if (r === 'need_admin' || r === 'declined') {
      return this.say(step, 'warn', `firewall_${r}`, { host: `${NAME}.local` }, r === 'declined' ? 'The firewall question was turned down: phones may not reach the system.' : 'The firewall rules need an administrator: phones may not reach the system.')
    }
    this.say(step, 'ok', 'firewall_ok', {}, 'The firewall lets phones in (Apache and repo.local).')
  }

  async step_apache(step) {
    const r = await this.startApache()
    if (r.error) return this.say(step, 'error', `apache_${r.error}`, { ports: r.ports || '', programs: r.programs || '' }, `Apache: ${r.error} ${r.programs || ''}`, r.detail)
    this.say(step, 'ok', 'apache_ok', { http: this.settings.httpPort, https: this.settings.httpsPort }, `Apache answers on ports ${this.settings.httpPort} and ${this.settings.httpsPort} (${r.bin}).`)
  }

  async startApache() {
    this.setPart('apache', 'starting')
    const r = await platform.startApache(this.ctx, { crt: this.cert.files.crt, key: this.cert.files.key, newCert: this.cert.newCert })
    this.cert.newCert = false // Apache has it now: a restart does not need to reload it
    this.setPart('apache', r.error ? 'failed' : 'running', { error: r.error || null })
    return r
  }

  async step_database(step) {
    // Only adds tables and columns, never deletes
    const { code, out } = await this.artisan('migrate', '--force')
    if (code !== 0) return this.say(step, 'error', 'db_failed', {}, 'Database step failed - check the DB_ lines in backend/.env.', out)
    // The first admin (PIN 1234), only when there is no admin yet
    await this.artisan('db:seed', '--force')
    this.say(step, 'ok', 'db_ok', {}, 'The database is up to date.')
  }

  async step_app(step) {
    const r = await this.startApp()
    if (r.error) return this.say(step, 'error', `app_${r.error}`, { port: this.settings.appPort }, `The system: ${r.error}`, r.detail)
    this.say(step, 'ok', 'app_ok', { port: this.settings.appPort }, `The system runs behind Apache (inner port ${this.settings.appPort}, this computer only).`)
  }

  /** PHP's own web server (as "php artisan serve" runs it), on this computer only. */
  async startApp() {
    const port = this.settings.appPort
    this.setPart('app', 'starting')
    if (await portOpen(port)) {
      await platform.stopOldCopies(this.ctx)
      if (await portOpen(port)) {
        this.setPart('app', 'failed', { error: 'port_busy' })
        return { error: 'port_busy' }
      }
    }
    const appDir = this.ctx.app
    const server = fs.existsSync(path.join(appDir, 'server.php')) ? path.join(appDir, 'server.php') : path.join(appDir, 'vendor', 'laravel', 'framework', 'src', 'Illuminate', 'Foundation', 'resources', 'server.php')
    const args = ['-d', 'upload_max_filesize=50M', '-d', 'post_max_size=200M', '-d', 'max_file_uploads=100', '-d', 'memory_limit=512M', '-S', `127.0.0.1:${port}`, server]
    const child = spawn(this.php, args, { cwd: path.join(appDir, 'public'), env: { ...process.env, ...platform.appServerEnv() }, windowsHide: true })
    this.child = child
    let tail = ''
    const onData = (d) => {
      const text = tail + d.toString()
      const lines = text.split(/\r?\n/)
      tail = lines.pop()
      for (const line of lines) this.logs.appLine(line)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (e) => this.logs.appLine(`PHP Fatal error: ${e.message}`))
    child.on('exit', (code) => this.onAppExit(child, code))
    const up = await waitFor(async () => child.exitCode === null && (await urlOk(`http://127.0.0.1:${port}/api/network/ping`)), 30)
    if (!up) {
      await killTree(child.pid)
      this.setPart('app', 'failed', { error: 'failed' })
      return { error: 'failed', detail: tail }
    }
    if (this.settings.preventSleep || this.settings.keepScreenOn) this.awake = platform.keepAwake(child.pid)
    this.setPart('app', 'running', { pid: child.pid, error: null })
    return {}
  }

  onAppExit(child, code) {
    if (child !== this.child) return
    this.child = null
    this.logs.launcher(this.stopping ? 'info' : 'warn', 'app_exited', { code }, `The system's web server stopped (code ${code}).`)
    if (!this.stopping && ['running', 'problem'].includes(this.state.phase)) this.restartPart('app', 'exited')
  }

  async step_check(step) {
    const host = `${NAME}.local`
    const { httpsPort } = this.settings
    // a) Apache + certificate + the system, asked for repo.local the way a phone asks
    const ca = fs.readFileSync(this.cert.files.caCrt)
    const r = await request(`https://127.0.0.1:${httpsPort}/api/network/ping`, { ca, servername: host, timeout: 15000 })
    let problem = null
    if (r.status !== 200) {
      problem = r.error === 'ECONNREFUSED' ? 'https_refused' : /ALTNAME/.test(r.error || '') ? 'https_name' : /CERT|SIGNATURE|SELF_SIGNED|ISSUER/.test(r.error || '') ? 'https_cert' : r.status ? 'https_status' : 'https_other'
      this.note('error', `check_${problem}`, { status: r.status || '', error: r.error || '', port: httpsPort }, `https for ${host} failed: ${r.error || r.status}`)
    }
    // b) the name: this computer must be called repo, and repo.local must lead to it
    let here = false
    if (this.nameAnnounced) {
      const found = await platform.resolveName(host)
      const mine = [...this.state.info.ips, '127.0.0.1']
      here = found.some((a) => mine.includes(a))
      const others = found.filter((a) => !mine.includes(a))
      if (others.length) this.note('warn', 'check_name_other', { host, ips: others.join(', '), name: NAME }, `${host} also leads to ${others.join(', ')}, which is not this computer.`)
      if (!found.length) this.note('warn', 'check_name_unresolved', { host }, `This computer could not look up ${host} itself.`)
    }
    const ready = !problem && this.nameAnnounced
    const https = (h) => `https://${h}${portSuffix(httpsPort, 443)}`
    this.state.info.repoReady = ready
    this.state.info.phoneUrl = https(host)
    // Phones install the certificate authority once, from this file (plain http: they do not trust https yet)
    this.state.info.certUrl = `http://${host}${portSuffix(this.settings.httpPort, 80)}/repo-ca.crt`
    // This computer opens repo.local too; if it cannot find it, its address on the chosen network (never localhost)
    const ip = this.chosen()?.ip || this.state.info.ip
    this.state.info.openUrl = !ip ? this.state.info.phoneUrl : problem ? `http://${ip}${portSuffix(this.settings.httpPort, 80)}` : here ? https(host) : https(ip)
    // c) QR labels print with https://repo.local
    const qrOut = (await this.artisan('repo:qr-address')).out
    const qr = (qrOut.match(/QR address: (\S+)/) || [])[1] || ''
    const want = `https://${host}`
    if (qr === want) this.note('ok', 'qr_ok', { url: want }, `QR labels print with ${want}`)
    else if (this.nameAnnounced && httpsPort === 443) {
      // Refused when labels were printed with the old address: they would stop opening
      const set = await this.artisan('repo:qr-address', want)
      if (set.code === 0) this.note('ok', 'qr_set', { url: want, before: qr || '-' }, `QR labels now print with ${want} (before: ${qr || '-'})`)
      else this.note('warn', 'qr_refused', { url: want, qr: qr || '-' }, `QR labels still print with ${qr}.`, set.out)
    } else this.note('warn', 'qr_not_ready', { qr: qr || '-', url: want, name: NAME }, `QR labels print with ${qr || '-'}. Do not print labels until ${want} works.`)
    this.state.info.qr = qr
    if (problem) return this.say(step, 'warn', 'check_problem', { host }, `${https(host)} is NOT ready.`)
    this.say(step, ready ? 'ok' : 'warn', ready ? 'check_ready' : 'check_not_ready', { url: https(host) }, ready ? `Phones and QR labels: ${https(host)}` : `${https(host)} is not ready for phones yet.`)
  }

  /* ---------------------------------------------------------------- the print station */

  async step_station(step) {
    if (!this.settings.printStation) {
      this.setPart('station', 'off')
      return this.say(step, 'skipped', 'station_off', {}, 'The print station is turned off in the settings.')
    }
    const r = await this.openStation({ first: true })
    this.say(step, r.level, r.k, r.p, r.text)
  }

  stationProfile() {
    return path.join(this.ctx.app, 'storage', 'app', 'print-station', isWin ? 'edge' : 'browser')
  }

  /** Edge (or Chrome) in its own profile with silent printing: issued vouchers print by themselves. */
  async openStation({ first = false, asked = false } = {}) {
    if (first || !this.station) {
      const { out } = await this.artisan('repo:print-station', `--base=http://127.0.0.1:${this.settings.appPort}`)
      this.station = {
        url: (out.match(/^Print station: (\S+)/m) || [])[1] || null,
        ask: ((out.match(/^Open requests: (.+)$/m) || [])[1] || '').trim() || null,
        open: /^Open now: yes/m.test(out),
        browser: await platform.findBrowser(),
      }
    }
    const s = this.station
    if (!s.url) {
      this.setPart('station', 'failed', { error: 'no_url' })
      return { level: 'warn', k: 'station_no_url', p: {}, text: 'The print station address could not be read - vouchers will not print by themselves.' }
    }
    if (!s.browser) {
      this.setPart('station', 'failed', { error: 'no_browser' })
      return { level: 'warn', k: 'station_no_browser', p: {}, text: 'Neither Microsoft Edge nor Google Chrome was found - vouchers will not print by themselves.' }
    }
    if (first && s.ask) fs.rmSync(s.ask, { force: true })
    if (first && s.open) {
      this.setPart('station', 'running')
      return { level: 'ok', k: 'station_already', p: {}, text: 'The print station is already open in another window.' }
    }
    // The printer chosen in the settings (empty: the computer's default printer)
    if (this.settings.stationPrinter) {
      try {
        setStationPrinter(this.stationProfile(), this.settings.stationPrinter)
      } catch (e) {
        this.logs.launcher('warn', 'station_printer_failed', {}, 'Could not set the print station printer.', e.message)
      }
    }
    const ok = await platform.openStation(s.browser, this.stationProfile(), [...STATION_ARGS, `--app=${s.url}`])
    this.setPart('station', ok ? 'running' : 'failed', { error: ok ? null : 'failed' })
    if (asked && ok) this.logs.launcher('ok', 'station_reopened', {}, 'Print station opened (asked from a phone).')
    return ok
      ? { level: 'ok', k: 'station_opened', p: { browser: s.browser.name }, text: `Opened in ${s.browser.name}: vouchers print on the default printer (put A5 paper in it).` }
      : { level: 'warn', k: 'station_failed', p: { browser: s.browser.name }, text: `${s.browser.name} did not start - vouchers will not print by themselves.` }
  }

  /* ---------------------------------------------------------------- watching */

  watch() {
    this.stopWatching()
    const misses = { mysql: 0, apache: 0, app: 0 }
    let busy = false
    // Parts that stop by themselves: two checks in a row (10 s) before restarting
    this.timers.push(
      setInterval(async () => {
        if (busy || !['running', 'problem'].includes(this.state.phase)) return
        busy = true
        try {
          const checks = {
            mysql: () => portOpen(this.dbPort),
            apache: () => platform.apacheRunning(this.ctx),
            app: async () => !!this.child && (await urlOk(`http://127.0.0.1:${this.settings.appPort}/api/network/ping`, { timeout: 10000 })),
          }
          for (const [part, check] of Object.entries(checks)) {
            const st = this.state.parts[part].status
            if (st !== 'running') continue
            if (await check()) misses[part] = 0
            else if (++misses[part] >= (part === 'app' ? 3 : 2)) {
              misses[part] = 0
              await this.restartPart(part, 'not_answering')
            }
          }
        } finally {
          busy = false
        }
      }, 5000),
    )
    // Networks that come and go: phones are told, the certificate follows the address
    let netBusy = false
    this.timers.push(
      setInterval(async () => {
        if (netBusy || !['running', 'problem'].includes(this.state.phase)) return
        if (networksKey(connectedNetworks()) === this.networksKey) return
        netBusy = true
        try {
          await this.networkChanged()
        } finally {
          netBusy = false
        }
      }, 5000),
    )
    // Windows turns its hotspot off when no phone used it for a while: on again while the system runs
    if (isWin) {
      this.timers.push(
        setInterval(async () => {
          if (!this.hotspotOurs || !['running', 'problem'].includes(this.state.phase)) return
          const st = await platform.hotspotStatus()
          this.state.info.hotspot = st
          if (st.state === 'Off' && this.hotspotOurs) {
            this.logs.launcher('warn', 'hotspot_reopened', {}, 'Windows turned the hotspot off - turning it on again.')
            await this.hotspotOn()
          }
          this.emitState()
        }, 60000),
      )
    }
    // A phone asked for the print station (the system leaves a file for this)
    this.timers.push(
      setInterval(() => {
        const ask = this.station?.ask
        if (!ask || !this.settings.printStation || !fs.existsSync(ask)) return
        fs.rmSync(ask, { force: true })
        this.openStation({ asked: true })
      }, 1000),
    )
  }

  stopWatching() {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  /** Starts a part again after it stopped by itself, a few times; then leaves it with its error. */
  async restartPart(part, why, { byHand = false } = {}) {
    const info = this.state.parts[part]
    if (info.status === 'restarting') return
    const now = Date.now()
    info.history = byHand ? [] : (info.history || []).filter((t) => now - t < RESTART_WINDOW)
    if (!byHand && info.history.length >= RESTARTS) {
      this.setPart(part, 'failed', { error: 'gave_up' })
      this.logs.launcher('error', 'part_gave_up', { part, n: RESTARTS }, `${part} stopped ${RESTARTS} times in 10 minutes: no more restarts. Press "Try again" once the cause is fixed.`)
      this.setPhase('problem')
      return
    }
    info.history.push(now)
    info.restarts = (info.restarts || 0) + 1
    if (!byHand) this.logs.launcher('warn', 'part_down', { part, why }, `${part} stopped by itself (${why}) - starting it again.`)
    this.setPart(part, 'restarting')
    let r
    if (part === 'mysql') r = await this.startMysql()
    else if (part === 'apache') {
      if (!isWin) await platform.stopApache(this.ctx)
      r = await this.startApache()
    } else if (part === 'app') {
      if (this.child) {
        const old = this.child
        this.child = null
        await killTree(old.pid)
      }
      r = await this.startApp()
    } else if (part === 'station') {
      const s = await this.openStation({ first: true })
      r = s.level === 'ok' ? {} : { error: s.k }
    }
    if (r?.error) {
      this.logs.launcher('error', 'part_restart_failed', { part, error: r.error }, `${part} did not start again: ${r.error}`, r.detail)
      this.setPart(part, 'failed', { error: r.error })
      // Not given up yet: the next check tries again (counted)
      if (!byHand) setTimeout(() => this.state.parts[part].status === 'failed' && this.state.parts[part].error !== 'gave_up' && this.restartPart(part, 'failed_again'), 10000)
    } else {
      this.logs.launcher('ok', 'part_restarted', { part }, `${part} runs again.`)
    }
    const anyFailed = ['mysql', 'apache', 'app'].some((p) => this.state.parts[p].status === 'failed')
    if (['running', 'problem'].includes(this.state.phase)) this.setPhase(anyFailed ? 'problem' : 'running')
  }

  /* ---------------------------------------------------------------- stopping */

  /** Stops the system: its web server, Apache and the print station. MySQL keeps running (it holds the data). */
  async stop() {
    if (['stopped', 'stopping'].includes(this.state.phase)) return
    this.stopping = true
    this.setPhase('stopping')
    this.stopWatching()
    this.logs.launcher('info', 'stopping', {}, 'Stopping the system.')
    if (this.child) {
      const child = this.child
      this.child = null
      await killTree(child.pid)
    }
    await platform.stopOldCopies(this.ctx)
    this.setPart('app', 'stopped')
    const apache = await platform.stopApache(this.ctx)
    this.setPart('apache', apache === 'service' ? 'running' : 'stopped', { note: apache === 'service' ? 'service' : null })
    await platform.closeStation(this.stationProfile())
    this.setPart('station', 'stopped')
    // Only while the system runs: the name and the hotspot this launcher opened
    await this.announcer.stop()
    this.state.info.nameAnnounced = false
    if (this.hotspotOurs) await this.hotspotOff()
    await this.device?.restore()
    this.setPart('mysql', (await portOpen(this.dbPort)) ? 'running' : 'stopped', { note: 'kept' })
    this.state.startedAt = null
    this.stopping = false
    this.logs.launcher('ok', 'stopped', {}, 'The system stopped.')
    this.setPhase('stopped')
  }

  /** Log files the log tab follows. */
  logFiles() {
    const files = [
      { source: 'system', file: path.join(this.ctx.app, 'storage', 'logs', 'laravel.log'), parse: (l) => parseLaravel(l) },
      { source: 'apache', file: platform.apacheLogFile(this.ctx), parse: parseApache },
    ]
    const mysqlLog = platform.mysqlLogFile(this.ctx)
    if (mysqlLog) files.push({ source: 'mysql', file: mysqlLog, parse: parseMysql })
    return files
  }

  /** Whether the system answers right now (to show the real state when the launcher opens). */
  async answering() {
    return urlOk(`http://127.0.0.1:${this.settings.appPort}/api/network/ping`, { timeout: 3000 })
  }

  async quit() {
    this.stopWatching()
    await sleep(0)
  }
}
