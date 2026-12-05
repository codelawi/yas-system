// The launcher: a window with the system's status, logs and settings, and an icon next to the
// clock. Closing the window keeps the system running; it stops only from the Stop button.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, powerSaveBlocker, safeStorage, shell, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Device } from './device.js'
import { LogHub } from './logs.js'
import { LauncherPin } from './pin.js'
import { connectedNetworks, networksKey } from './network.js'
import { isMac, isWin, readEnv, run, writeEnv } from './proc.js'
import { cleanPatch, findSystemRoot, loadSettings, pinFile, saveSettings, settingsFile, testDataDir } from './settings.js'
import { testPageHtml } from './station.js'
import { platform, System } from './system.js'
import { DEFAULT_REPO, Updater } from './updater.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const UNLOCK_MS = 2 * 60000 // after a right PIN, other protected actions do not ask again for 2 minutes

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

// New versions from GitHub Releases (updater.js)
const updater = new Updater({
  root: () => root,
  repo: () => settings.updateRepo || DEFAULT_REPO,
  token: () => readToken(),
  system: () => system,
  logs,
  exePath: () => (isWin && app.isPackaged ? process.env.PORTABLE_EXECUTABLE_FILE || null : null),
})
updater.on('state', () => send('state', fullState()))

/** The GitHub token, kept encrypted by the computer (Windows: the user's account; macOS: the keychain). */
function readToken() {
  if (!settings.githubToken || !safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.decryptString(Buffer.from(settings.githubToken, 'base64'))
  } catch {
    return null
  }
}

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
  system.readNetworks({ names: true }).catch(() => {}) // the list next to Start
}

function updateSettings(patch) {
  settings = { ...settings, ...patch }
  if (root) saveSettings(settingsFile(root), settings)
  if (system) system.setRoot(root, settings)
}

function fullState(state = system?.getState()) {
  const { githubToken, lidSaved: _lidSaved, ...shown } = settings
  return {
    ...(state || { phase: 'no_root', steps: [], parts: {}, notices: [], info: {} }),
    root,
    platform: process.platform,
    version: app.getVersion(),
    settings: { ...shown, hasPin: launcherPin.isSet, hasGithubToken: !!githubToken },
    pinFile: root ? pinFile(root) : '',
    unlocked: Date.now() < unlockedUntil,
    needsSetup: !!root && !fs.existsSync(path.join(root, 'backend', '.env')),
    update: { ...updater.state, gitCopy: !!root && updater.isGitCopy, busy: updater.busy },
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

/** Stopping and quitting need the launcher's PIN: asked in the window. */
function askInWindow(action) {
  showWindow()
  const ask = () => send('ask', action)
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', ask)
  else ask()
}

/** repo.local, or this computer's address on the system's network: never localhost. */
function openSystem() {
  const url = system?.state.info.openUrl || system?.state.info.phoneUrl
  if (url) shell.openExternal(url)
}

/* ---------------------------------------------------------------- starting with the computer */

function applyLoginItem() {
  if (!app.isPackaged) return // a copy run from the source would register Electron itself
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, path: exe, args: ['--autostart'] })
}

/* ---------------------------------------------------------------- the launcher's PIN */

// Its own PIN (not one of the system's users): made at the first open, changed in the settings
const launcherPin = new LauncherPin(() => (root ? pinFile(root) : null))

/** Lets a protected action through: still unlocked, or the right PIN. Without a PIN yet, it must be made first. */
function guard(given) {
  if (!root) return { ok: true } // no system to protect
  if (!launcherPin.isSet) return { ok: false, reason: 'no_pin' }
  if (Date.now() < unlockedUntil) return { ok: true }
  if (!given) return { ok: false, reason: 'need_pin' }
  const r = launcherPin.check(given)
  if (r.ok) {
    unlockedUntil = Date.now() + UNLOCK_MS
    logs.launcher('info', 'pin_ok', {}, "The launcher's PIN was given.")
  } else logs.launcher('warn', 'pin_wrong', {}, "A wrong launcher PIN was given.")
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
  // The network is picked next to Start, while the system is stopped (no PIN: anyone may start it)
  handle('start', (network) => {
    if (!system) return { ok: false }
    const stopped = !['starting', 'running', 'problem', 'stopping'].includes(system.state.phase)
    const choice = typeof network === 'string' ? network.slice(0, 200) : ''
    if (stopped && choice && choice !== settings.network) updateSettings({ network: choice, networkName: system.networkLabel(choice) })
    system.start({ reason: 'button' })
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
  handle('unlock', (given) => guard(given))
  handle('pinCreate', (newPin) => {
    const r = launcherPin.create(String(newPin ?? ''))
    if (!r.ok) return r
    unlockedUntil = Date.now() + UNLOCK_MS // whoever made it may go on with what they were doing
    logs.launcher('ok', 'pin_created', {}, "The launcher's PIN was made.")
    send('state', fullState())
    return r
  })
  handle('pinChange', (current, newPin) => {
    const r = launcherPin.change(String(current ?? ''), String(newPin ?? ''))
    if (r.ok) logs.launcher('ok', 'pin_changed', {}, "The launcher's PIN was changed.")
    else if (r.reason === 'wrong_pin') logs.launcher('warn', 'pin_wrong', {}, 'A wrong launcher PIN was given.')
    return r
  })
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
    // serverOnly (first-time setup): the database itself is made at the first start
    const code = 'try { new PDO("mysql:host=".getenv("T_HOST").";port=".getenv("T_PORT").(getenv("T_DB") !== "" ? ";dbname=".getenv("T_DB") : ""), getenv("T_USER"), getenv("T_PASS"), [PDO::ATTR_TIMEOUT => 5]); echo "OK"; } catch (Throwable $e) { echo $e->getMessage(); }'
    const r = await run(php, ['-r', code], { env: { T_HOST: pick('host') || '127.0.0.1', T_PORT: pick('port') || '3306', T_DB: db?.serverOnly ? '' : pick('database'), T_USER: pick('username'), T_PASS: password }, timeout: 20000 })
    return r.out === 'OK' ? { ok: true } : { ok: false, message: r.out }
  })
  handle('networks', async () => {
    if (!system) return { ok: false }
    await system.readNetworks({ names: true })
    return { ok: true }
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
  /* ---- updates */
  handle('updateCheck', async () => {
    await updater.check()
    return { ok: !updater.state.error }
  })
  handle('updateInstall', async (pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    if (updater.busy) return { ok: false, reason: 'busy' }
    if (updater.isGitCopy) return { ok: false, reason: 'git_copy' }
    updater.install() // follows in the state (steps and progress)
    return { ok: true }
  })
  handle('setToken', async (token, pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    const clean = String(token || '').trim()
    if (!clean) updateSettings({ githubToken: '' })
    else {
      if (!safeStorage.isEncryptionAvailable()) return { ok: false, reason: 'no_encryption' }
      if (!/^[\w-]{20,255}$/.test(clean)) return { ok: false, reason: 'bad_format' }
      updateSettings({ githubToken: safeStorage.encryptString(clean).toString('base64') })
    }
    logs.launcher('info', clean ? 'token_saved_log' : 'token_removed', {}, clean ? 'GitHub token saved (encrypted).' : 'GitHub token removed.')
    send('state', fullState())
    if (clean) await updater.check()
    return { ok: true, error: updater.state.error }
  })
  /* ---- backups */
  handle('backups', async () => (system ? system.backups() : { error: 'no_root' }))
  handle('backupNow', async () => (system ? system.backupNow() : { error: 'no_root' }))
  handle('restore', async (file, pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    if (!system || !/^backup-[\w.-]+\.zip$/.test(String(file))) return { ok: false, reason: 'bad_file' }
    return system.restore(String(file))
  })
  handle('restoreFile', async (pin) => {
    const g = await guard(pin)
    if (!g.ok) return g
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Backup', extensions: ['zip'] }] })
    if (r.canceled || !r.filePaths[0]) return { ok: false, reason: 'canceled' }
    return system.restore(r.filePaths[0])
  })
  handle('openFolder', (folder) => {
    if (folder && fs.existsSync(String(folder))) shell.openPath(String(folder))
  })
  /* ---- the print station's printer */
  handle('printers', async () => {
    const list = win && !win.isDestroyed() ? await win.webContents.getPrintersAsync() : []
    return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }))
  })
  handle('testPrint', async (printer) => printTestPage(String(printer || '')))
  /* ---- first-time setup (replaces setup.bat): backend/.env, then a normal start */
  handle('setup', async (db) => {
    if (!root || !system) return { ok: false, reason: 'no_root' }
    const env = path.join(root, 'backend', '.env')
    if (fs.existsSync(env)) return { ok: false, reason: 'already' }
    const template = path.join(root, 'backend', '.env.production.example')
    if (fs.existsSync(template)) fs.copyFileSync(template, env)
    else fs.writeFileSync(env, 'APP_NAME="Equipment Repository"\nAPP_ENV=production\nAPP_KEY=\nAPP_DEBUG=false\nDB_CONNECTION=mysql\n')
    const changes = {}
    for (const [k, key] of Object.entries(DB_KEYS)) if (db?.[k] !== undefined && db[k] !== null) changes[key] = String(db[k])
    writeEnv(env, changes)
    logs.launcher('ok', 'setup_env', {}, 'First-time setup: backend/.env created.')
    send('state', fullState())
    firstSetup()
    return { ok: true }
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

/** The first start after the setup: a normal start, then the first backup (as setup.bat did). */
async function firstSetup() {
  await system.start({ reason: 'setup' })
  if (!['running', 'problem'].includes(system.state.phase)) return
  await system.backupNow('after-setup')
  system.note('ok', 'setup_done', { pin: '1234' }, 'Setup done. The first admin PIN is 1234: change it on the Users page.')
}

/** Prints an A5 test page on the print station's printer (silently, as the station does). */
function printTestPage(printer) {
  const ar = settings.lang !== 'en'
  const html = testPageHtml({
    dir: ar ? 'rtl' : 'ltr',
    title: ar ? 'صفحة تجربة — محطة الطباعة' : 'Test page — print station',
    lines: [
      ar ? `الطابعة: ${printer || 'الطابعة الافتراضية للجهاز'}` : `Printer: ${printer || "the computer's default printer"}`,
      ar ? `الوقت: ${new Date().toLocaleString('ar-u-nu-latn')}` : `Time: ${new Date().toLocaleString('en-GB')}`,
      ar ? 'إذا ظهرت هذه الصفحة كاملة على ورق A5 فالطابعة جاهزة لسندات الصرف.' : 'If this page prints whole on A5 paper, the printer is ready for issue vouchers.',
    ],
  })
  return new Promise((resolve) => {
    const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } })
    page.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    page.webContents.once('did-finish-load', () => {
      page.webContents.print({ silent: true, deviceName: printer || undefined, pageSize: 'A5', printBackground: true }, (ok, reason) => {
        page.destroy()
        logs.launcher(ok ? 'ok' : 'warn', ok ? 'test_print_sent' : 'test_print_failed', { printer: printer || '-', reason: reason || '' }, ok ? `Test page sent to ${printer || 'the default printer'}.` : `Test page not printed: ${reason}`)
        resolve({ ok, reason: reason || null })
      })
    })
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
  watchNetworks()
  // An update interrupted by a crash is undone before anything starts
  if (root) await updater.recover().catch((e) => logs.launcher('error', 'update_recover_failed', {}, 'Could not undo an interrupted update.', e.stack))
  if (isWin && process.env.PORTABLE_EXECUTABLE_FILE) fs.rmSync(path.join(path.dirname(process.env.PORTABLE_EXECUTABLE_FILE), 'Equipment Repository.old.exe'), { force: true })
  updater.watch()
  // At boot the system starts by itself; opened by hand too, unless turned off in the settings.
  // A copy left running (the launcher was closed by force) is started again, to watch it.
  const needsSetup = !!root && !fs.existsSync(path.join(root, 'backend', '.env'))
  if (system && !needsSetup && (autostarted || settings.startOnOpen || (await system.answering()))) system.start({ reason: autostarted ? 'boot' : 'opened' })
  // Not started: a lid setting left changed by a launcher closed by force is put back
  else if (device && settings.lidSaved) device.restoreLid()
})

/** While the system is stopped, the list next to Start follows the networks that come and go. */
function watchNetworks() {
  setInterval(() => {
    if (!system || ['starting', 'running', 'problem', 'stopping'].includes(system.state.phase)) return
    if (networksKey(connectedNetworks()) !== system.networksKey) system.readNetworks({ names: true }).catch(() => {})
  }, 5000)
}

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

