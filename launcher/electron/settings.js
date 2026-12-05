// The launcher's own settings: a JSON file in the system's storage folder (kept by updates and
// backups), next to the system it starts.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HOTSPOT_ID } from './network.js'

export const DEFAULTS = {
  lang: 'ar',
  phpPath: '', // empty: found by itself
  xamppPath: '', // empty: C:\xampp on Windows, /Applications/XAMPP/xamppfiles on a Mac
  appPort: 8000, // the system itself, on this computer only; Apache forwards to it
  httpPort: 80,
  httpsPort: 443,
  openAtLogin: true, // the launcher starts with the computer
  startOnOpen: true, // and starts the system by itself
  printStation: true,
  stationPrinter: '', // the printer vouchers print on; empty: the computer's default printer
  // The network the system runs on, picked next to Start: an interface (en0, "Wi-Fi"...), or
  // "hotspot" for this computer's own Windows hotspot (opened with the system). Empty: not
  // picked yet, the best one is suggested. Only devices on it (and this computer) reach the system.
  network: '',
  networkName: '', // its name when it was picked (Wi-Fi name...), for messages while it is away
  hotspotSsid: 'repo',
  hotspotPassword: '', // made on first use
  // While the system runs (put back when it stops)
  preventSleep: true, // the computer does not sleep
  keepScreenOn: true, // nor does its screen turn off
  lidNoSleep: true, // closing the lid does nothing (a Mac asks for its password once)
  lidSaved: null, // the lid setting before the launcher changed it: put back even after a crash
  updateRepo: 'codelawi/yas-system', // where new versions are published (GitHub Releases)
  githubToken: '', // a read-only GitHub token, encrypted by the computer (safeStorage); never sent to the window
  trustAskedFor: '', // the certificate authority this computer was already asked to trust
}

/**
 * Where the settings of the system in `root` live. REPO_LAUNCHER_DATA (for testing next to a
 * copy of the system that is already running) moves them, and the Mac's Apache files, elsewhere.
 */
export const testDataDir = () => process.env.REPO_LAUNCHER_DATA || null
export const settingsFile = (root) => (testDataDir() ? path.join(testDataDir(), 'settings.json') : path.join(root, 'backend', 'storage', 'app', 'launcher', 'settings.json'))

/** The launcher's PIN (pin.js), next to the settings: deleting it lets a new PIN be made. */
export const pinFile = (root) => path.join(path.dirname(settingsFile(root)), 'pin.json')

export function loadSettings(file) {
  let saved
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { ...DEFAULTS }
  }
  // Older settings: the hotspot had a switch of its own, and the admins' PINs came from the system
  if (saved.hotspotOnStart && !saved.network) saved.network = HOTSPOT_ID
  delete saved.hotspotOnStart
  delete saved.adminPins
  return { ...DEFAULTS, ...saved }
}

export function saveSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2))
  fs.renameSync(tmp, file)
}

/** Only known keys with the right type get through (the settings screen sends the rest). */
export function cleanPatch(patch) {
  const out = {}
  for (const [key, value] of Object.entries(patch || {})) {
    // The network is picked next to Start (while the system is stopped), not on the settings screen
    if (!(key in DEFAULTS) || ['trustAskedFor', 'lidSaved', 'githubToken', 'network', 'networkName'].includes(key)) continue
    const def = DEFAULTS[key]
    if (typeof def === 'number') {
      const n = Number(value)
      if (Number.isInteger(n) && n > 0 && n < 65536) out[key] = n
    } else if (typeof def === 'boolean') out[key] = !!value
    else if (typeof def === 'string') out[key] = String(value ?? '').trim()
  }
  if (out.lang && !['ar', 'en'].includes(out.lang)) delete out.lang
  if ('updateRepo' in out && !/^[\w.-]+\/[\w.-]+$/.test(out.updateRepo)) delete out.updateRepo
  // Wi-Fi rules: a name of 1-32 bytes, a password of 8-63 characters
  if ('hotspotSsid' in out && !(out.hotspotSsid && Buffer.byteLength(out.hotspotSsid) <= 32)) delete out.hotspotSsid
  if ('hotspotPassword' in out && !(out.hotspotPassword.length >= 8 && out.hotspotPassword.length <= 63 && /^[\x20-\x7e]+$/.test(out.hotspotPassword))) delete out.hotspotPassword
  return out
}

/**
 * The system folder: the first folder with backend/artisan, looking upward from each start
 * (the launcher lives inside the system folder).
 */
export function findSystemRoot(starts) {
  for (const start of starts.filter(Boolean)) {
    let dir = path.resolve(start)
    for (let i = 0; i < 8; i++) {
      if (fs.existsSync(path.join(dir, 'backend', 'artisan'))) return dir
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
  }
  return null
}

/** A hotspot password that is easy to read out and type (no 0/O, 1/l/I). */
export function newHotspotPassword(length = 10) {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  let out = ''
  for (const b of crypto.randomBytes(length)) out += letters[b % letters.length]
  return out
}
