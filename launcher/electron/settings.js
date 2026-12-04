// The launcher's own settings: a JSON file in the system's storage folder (kept by updates and
// backups), next to the system it starts.
import fs from 'node:fs'
import path from 'node:path'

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
  adminPins: [], // PIN hashes of the admins (offline_pin), to check a PIN while the database is down
  trustAskedFor: '', // the certificate authority this computer was already asked to trust
}

/**
 * Where the settings of the system in `root` live. REPO_LAUNCHER_DATA (for testing next to a
 * copy of the system that is already running) moves them, and the Mac's Apache files, elsewhere.
 */
export const testDataDir = () => process.env.REPO_LAUNCHER_DATA || null
export const settingsFile = (root) => (testDataDir() ? path.join(testDataDir(), 'settings.json') : path.join(root, 'backend', 'storage', 'app', 'launcher', 'settings.json'))

export function loadSettings(file) {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch {
    return { ...DEFAULTS }
  }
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
    if (!(key in DEFAULTS) || key === 'adminPins' || key === 'trustAskedFor') continue
    const def = DEFAULTS[key]
    if (typeof def === 'number') {
      const n = Number(value)
      if (Number.isInteger(n) && n > 0 && n < 65536) out[key] = n
    } else if (typeof def === 'boolean') out[key] = !!value
    else if (typeof def === 'string') out[key] = String(value ?? '').trim()
  }
  if (out.lang && !['ar', 'en'].includes(out.lang)) delete out.lang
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
