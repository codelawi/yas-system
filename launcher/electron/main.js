// The launcher: a window with the system's status, logs and settings, and an icon next to the
// clock. Closing the window keeps the system running; it stops only from the Stop button.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, powerSaveBlocker, shell, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Device } from './device.js'
import { LogHub } from './logs.js'
import { PinChecker } from './pin.js'
import { isMac, isWin, readEnv, run, writeEnv } from './proc.js'
import { cleanPatch, findSystemRoot, loadSettings, saveSettings, settingsFile, testDataDir } from './settings.js'
import { platform, System } from './system.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const UNLOCK_MS = 2 * 60000 // after a right PIN, other admin actions do not ask again for 2 minutes

if (!app.requestSingleInstanceLock()) app.exit(0)

let autostarted = process.argv.includes('--autostart')
let win = null
let tray = null
let quitting = false
let unlockedUntil = 0
let root = null
let settings = loadSettings('')
let system = null
let device = null
const logs = new LogHub()

/* ---------------------------------------------------------------- the system folder and settings */

/** A folder chosen by hand when the launcher is not inside the system folder. */
const chosenRootFile = () => path.join(app.getPath('userData'), 'root.json')

function locateRoot() {
  let chosen = null
  try {
    chosen = JSON.parse(fs.readFileSync(chosenRootFile(), 'utf8')).root
  } catch {
    chosen = null
  }
  return findSystemRoot([chosen, process.env.PORTABLE_EXECUTABLE_DIR, path.dirname(app.getPath('exe')), app.getAppPath(), process.cwd()])
}

function useRoot(newRoot) {
  root = newRoot
  settings = root ? loadSettings(settingsFile(root)) : loadSettings('')
  logs.stopFollowing()
  if (!root) return
  logs.setDir(testDataDir() ? path.join(testDataDir(), 'logs') : path.join(root, 'backend', 'storage', 'logs', 'launcher'))
  if (system) {
    system.setRoot(root, settings)
    device.diskPath = root
  } else {
    device = new Device({
      platform,
      keepAwake: powerSaveBlocker,
      settings: () => settings,
      save: (patch) => updateSettings(patch),
      logs,
      diskPath: root,
    })
    system = new System({ root, settings, logs, onSettings: (patch) => updateSettings(patch), device })
    system.on('state', (state) => {
      send('state', fullState(state))
      updateTray()
    })
  }
  for (const f of system.logFiles()) logs.follow(f.source, f.file, f.parse)
}

function updateSettings(patch) {
  settings = { ...settings, ...patch }
  if (root) saveSettings(settingsFile(root), settings)
  if (system) system.setRoot(root, settings)
}

function fullState(state = system?.getState()) {
  const { adminPins, ...shown } = settings
  return {
    ...(state || { phase: 'no_root', steps: [], parts: {}, notices: [], info: {} }),
    root,
    platform: process.platform,
    version: app.getVersion(),
    settings: { ...shown, hasAdminPins: adminPins.length > 0 },
    unlocked: Date.now() < unlockedUntil,
  }
}

/* ---------------------------------------------------------------- window and tray */

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data)
}

// Log lines are sent in small batches: a busy system writes many
let logBatch = []
logs.on('entry', (entry) => {
  logBatch.push(entry)
  if (logBatch.length === 1)
    setTimeout(() => {
      send('logs', logBatch)
      logBatch = []
    }, 250)
})

function createWindow({ show }) {
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Equipment Repository',
    icon: path.join(here, '..', 'build', 'tray-running@2x.png'),
    backgroundColor: '#f5f7fb',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  win.loadFile(path.join(here, '..', 'dist', 'index.html'))
  if (show) win.once('ready-to-show', () => win.show())
  // Closing the window keeps the system running: the icon next to the clock opens it again
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
    if (isMac) app.dock?.hide()
  })
  // Links open in the computer's browser, never inside the launcher
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow({ show: true })
  if (isMac) app.dock?.show()
  win.show()
  win.focus()
}

const TRAY_TEXT = {
  ar: { open: 'فتح لوحة التشغيل', openSystem: 'فتح النظام', start: 'تشغيل النظام', stop: 'إيقاف النظام…', quit: 'إنهاء…', running: 'النظام يعمل', stopped: 'النظام متوقف', starting: 'جارٍ تشغيل النظام…', problem: 'توجد مشكلة في النظام' },
  en: { open: 'Open the launcher', openSystem: 'Open the system', start: 'Start the system', stop: 'Stop the system…', quit: 'Quit…', running: 'The system runs', stopped: 'The system is stopped', starting: 'The system is starting…', problem: 'The system has a problem' },
}

function trayLook(phase) {
  if (phase === 'running') return 'running'
  if (phase === 'starting' || phase === 'stopping') return 'starting'
  if (phase === 'problem' || phase === 'failed') return 'problem'
  return 'stopped'
}

function updateTray() {
  if (!tray) return
  const phase = system?.state.phase || 'stopped'
  const look = trayLook(phase)
  const t = TRAY_TEXT[settings.lang] || TRAY_TEXT.ar
  tray.setImage(nativeImage.createFromPath(path.join(here, '..', 'build', `tray-${look}.png`)))
  tray.setToolTip(`Equipment Repository — ${t[look]}`)
  const running = ['running', 'problem', 'starting'].includes(phase)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t[look], enabled: false },
      { type: 'separator' },
      { label: t.open, click: showWindow },
      { label: t.openSystem, enabled: running, click: () => openSystem() },
      running ? { label: t.stop, click: () => askInWindow('stop') } : { label: t.start, enabled: !!system && phase !== 'stopping', click: () => system.start({ reason: 'tray' }) },
      { type: 'separator' },
      { label: t.quit, click: () => askInWindow('quit') },
    ]),
  )
}

/** Stopping and quitting need the admin PIN: asked in the window. */
function askInWindow(action) {
  showWindow()
  const ask = () => send('ask', action)
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', ask)
  else ask()
}

function openSystem() {
  const url = system?.state.info.openUrl || `http://localhost:${settings.appPort}`
  shell.openExternal(url)
}

/* ---------------------------------------------------------------- starting with the computer */

function applyLoginItem() {
  if (!app.isPackaged) return // a copy run from the source would register Electron itself
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, path: exe, args: ['--autostart'] })
}

/* ---------------------------------------------------------------- admin PIN */

const pins = new PinChecker({
  getPhp: () => system?.phpForCommands(),
  getApp: () => path.join(root, 'backend'),
  getHashes: () => settings.adminPins || [],
  setHashes: (hashes) => updateSettings({ adminPins: hashes }),
})

/** Lets an admin action through: still unlocked, or a right PIN. */
async function guard(pin) {
  if (Date.now() < unlockedUntil) return { ok: true }
  if (!pin) return { ok: false, reason: 'need_pin' }
  const r = await pins.check(pin)
  if (r.ok) {
    unlockedUntil = Date.now() + UNLOCK_MS
    logs.launcher('info', 'pin_ok', { name: r.name || '' }, `Admin PIN accepted${r.name ? ` (${r.name})` : ''}${r.unchecked ? ' (could not be checked)' : ''}.`)
  } else logs.launcher('warn', 'pin_wrong', {}, 'Wrong admin PIN.')
  return r
}

/* ---------------------------------------------------------------- what the window can ask */

const DB_KEYS = { host: 'DB_HOST', port: 'DB_PORT', database: 'DB_DATABASE', username: 'DB_USERNAME', password: 'DB_PASSWORD' }

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await fn(...args)
    } catch (e) {
      logs.launcher('error', 'unexpected', { message: e.message }, `Unexpected error: ${e.message}`, e.stack)
      return { ok: false, reason: 'error', message: e.message }
    }
  })
}

function registerIpc() {
  handle('state', () => fullState())
  handle('logs', () => logs.entries)
  handle('start', () => {
    system?.start({ reason: 'button' })
    return { ok: true }
  })
  handle('stop', async (pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    system?.stop()
    return { ok: true }
  })
  handle('retry', (part) => {
    if (!system || !['mysql', 'apache', 'app', 'station'].includes(part)) return { ok: false }
    system.restartPart(part, 'by_hand', { byHand: true })
    return { ok: true }
  })
  handle('quit', async (pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    quitting = true
    await system?.stop()
    app.quit()
    return { ok: true }
  })
  handle('unlock', (pin) => guard(pin))
  handle('lang', (lang) => {
    updateSettings(cleanPatch({ lang }))
    updateTray()
    send('state', fullState())
    return { ok: true }
  })
  handle('settings', async () => {
    const env = root ? readEnv(path.join(root, 'backend', '.env')) : {}
    const unlocked = Date.now() < unlockedUntil
    const db = Object.fromEntries(Object.entries(DB_KEYS).map(([k, key]) => [k, k === 'password' ? (unlocked ? env[key] || '' : '') : env[key] || '']))
    return {
      settings: fullState().settings,
      db,
      dbPasswordSet: !!env.DB_PASSWORD,
      detected: { php: system?.state.info.php || (await system?.phpForCommands()) || '', xampp: platform.defaultXampp },
      unlocked,
    }
  })
  handle('saveSettings', async ({ patch, db }, pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    const clean = cleanPatch(patch)
    updateSettings(clean)
    // These apply at once; the rest at the next start
    if (system && 'network' in clean) system.readNetworks().then(() => system.announcer.announce())
    if (system?.hotspotOurs && ('hotspotSsid' in clean || 'hotspotPassword' in clean)) system.hotspotOn()
    if (device?.state.active && ['preventSleep', 'keepScreenOn', 'lidNoSleep'].some((k) => k in clean)) device.apply({ interactive: true })
    let restart = Object.keys(clean).some((k) => ['phpPath', 'xamppPath', 'appPort', 'httpPort', 'httpsPort', 'printStation'].includes(k))
    if (db && root) {
      const changes = {}
      for (const [k, key] of Object.entries(DB_KEYS)) {
        if (db[k] === undefined || (k === 'password' && db[k] === null)) continue
        changes[key] = String(db[k])
      }
      const env = readEnv(path.join(root, 'backend', '.env'))
      if (Object.entries(changes).some(([key, value]) => (env[key] || '') !== value)) restart = true
      if (Object.keys(changes).length) writeEnv(path.join(root, 'backend', '.env'), changes)
    }
    applyLoginItem()
    updateTray()
    logs.launcher('info', 'settings_saved', {}, 'Settings saved.')
    send('state', fullState())
    return { ok: true, restart: restart && ['running', 'problem'].includes(system?.state.phase) }
  })
  handle('testDb', async (db) => {
    const php = await system?.phpForCommands()
    if (!php) return { ok: false, reason: 'no_php' }
    const env = readEnv(path.join(root, 'backend', '.env'))
    const pick = (k) => (db?.[k] === undefined || db?.[k] === null || (k === 'password' && db[k] === '') ? env[DB_KEYS[k]] || '' : String(db[k]))
    // The saved password goes only to the saved server (it is not shown, so it must not be sent elsewhere)
    const sameServer = pick('host') === (env.DB_HOST || '') && pick('port') === (env.DB_PORT || '')
    const password = db?.password ? String(db.password) : sameServer ? env.DB_PASSWORD || '' : ''
    const code = 'try { new PDO("mysql:host=".getenv("T_HOST").";port=".getenv("T_PORT").";dbname=".getenv("T_DB"), getenv("T_USER"), getenv("T_PASS"), [PDO::ATTR_TIMEOUT => 5]); echo "OK"; } catch (Throwable $e) { echo $e->getMessage(); }'
    const r = await run(php, ['-r', code], { env: { T_HOST: pick('host') || '127.0.0.1', T_PORT: pick('port') || '3306', T_DB: pick('database'), T_USER: pick('username'), T_PASS: password }, timeout: 20000 })
    return r.out === 'OK' ? { ok: true } : { ok: false, message: r.out }
  })
  handle('networks', async () => {
    if (!system) return { list: [], main: null, chosen: '' }
    await system.readNetworks({ names: true })
    const { networks, main } = system.state.info
    return { list: networks, main, chosen: settings.network, effective: system.chosenNetwork(), announced: system.announcer.running, pcName: system.pcName || '' }
  })
  handle('hotspot', async () => {
    if (!isWin) return { supported: false }
    const status = await platform.hotspotStatus()
    if (system) system.state.info.hotspot = status
    return { supported: true, ...status, ours: !!system?.hotspotOurs, ssid: settings.hotspotSsid, password: settings.hotspotPassword }
  })
  handle('hotspotSet', async (on, pin) => {
    if (!isWin || !system) return { ok: false }
    // Turning it off cuts the phones off: an admin's decision, like stopping the system
    if (!on) {
      const g = await guard(pin)
      if (!g.ok) return g
    }
    const r = on ? await system.hotspotOn() : await system.hotspotOff()
    logs.launcher(r.error || r.result !== 'Success' ? 'warn' : 'ok', on ? 'hotspot_turned_on' : 'hotspot_turned_off', { status: r.result || r.error || '' }, `Hotspot ${on ? 'on' : 'off'}: ${r.result || r.error}`)
    return { ok: !r.error && r.result === 'Success', ...r }
  })
  handle('deviceCheck', async () => {
    if (!device?.state.active) return { ok: false }
    await device.check({ clock: true, updates: true })
    return { ok: true }
  })
  handle('deviceLid', async () => {
    if (!device?.state.active) return { ok: false }
    const lid = await device.allowLid()
    logs.launcher(lid === 'on' ? 'ok' : 'warn', `dev_lid_${lid === 'on' ? 'allowed' : lid}`, {}, `Lid: ${lid}`)
    return { ok: lid === 'on', lid }
  })
  handle('openSystem', () => openSystem())
  handle('openUrl', (url) => {
    if (/^https?:\/\//.test(String(url))) shell.openExternal(String(url))
  })
  handle('openLogs', () => root && shell.openPath(path.join(root, 'backend', 'storage', 'logs')))
  handle('openStation', async () => {
    if (!system || !['running', 'problem'].includes(system.state.phase)) return { ok: false }
    const r = await system.openStation({ first: true })
    return { ok: r.level === 'ok' }
  })
  handle('pickRoot', async (pin) => {
    if (root) {
      const g = await guard(pin)
      if (!g.ok) return g
    }
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return { ok: false, reason: 'canceled' }
    const found = findSystemRoot([r.filePaths[0]])
    if (!found) return { ok: false, reason: 'not_system' }
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(chosenRootFile(), JSON.stringify({ root: found }))
    useRoot(found)
    send('state', fullState())
    return { ok: true }
  })
}

/* ---------------------------------------------------------------- the app */

app.on('second-instance', () => showWindow())
app.on('activate', () => showWindow())
app.on('before-quit', () => {
  quitting = true
})
app.on('window-all-closed', () => {
  /* stays in the tray */
})

app.whenReady().then(async () => {
  if (isMac && app.getLoginItemSettings().wasOpenedAtLogin) autostarted = true
  if (isWin) app.setAppUserModelId('local.repo.launcher')
  Menu.setApplicationMenu(null)
  registerIpc()
  useRoot(locateRoot())
  tray = new Tray(nativeImage.createFromPath(path.join(here, '..', 'build', 'tray-stopped.png')))
  tray.on('click', showWindow)
  updateTray()
  applyLoginItem()
  createWindow({ show: !autostarted })
  if (autostarted && isMac) app.dock?.hide()
  logs.launcher('info', 'launcher_opened', { version: app.getVersion(), autostart: autostarted }, `Launcher ${app.getVersion()} opened${autostarted ? ' with the computer' : ''} (${root || 'system folder not found'}).`)
  watchPower()
  // At boot the system starts by itself; opened by hand too, unless turned off in the settings.
  // A copy left running (the launcher was closed by force) is started again, to watch it.
  if (system && (autostarted || settings.startOnOpen || (await system.answering()))) system.start({ reason: autostarted ? 'boot' : 'opened' })
  // Not started: a lid setting left changed by a launcher closed by force is put back
  else if (device && settings.lidSaved) device.restoreLid()
})

/** The charger and sleep, as the computer reports them. */
function watchPower() {
  const running = () => ['running', 'problem'].includes(system?.state.phase)
  for (const event of ['on-ac', 'on-battery']) powerMonitor.on(event, () => device?.state.active && device.check())
  powerMonitor.on('suspend', () => running() && logs.launcher('warn', 'dev_suspend', {}, 'The computer is going to sleep: phones cannot reach the system until it wakes.'))
  powerMonitor.on('resume', () => {
    if (!running()) return
    logs.launcher('warn', 'dev_resumed', {}, 'The computer woke up: the system was out of reach while it slept.')
    device?.check()
  })
}

