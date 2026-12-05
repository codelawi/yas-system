// The launcher's own PIN, asked before stopping the system, quitting, or changing the settings.
// It is not a PIN of the system's users: it is made the first time the launcher opens and
// changed in the Settings tab. Only its hash is kept, in a file of its own next to the settings:
// deleting that file (a forgotten PIN) makes the launcher ask for a new one.
import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ITERATIONS = 200000
const MAX_TRIES = 5
const LOCK_MS = 60000

/** Digits only, 4 to 8 of them. */
export const validPin = (pin) => /^\d{4,8}$/.test(String(pin ?? ''))

/** `pbkdf2_sha256$<iterations>$<salt b64>$<hash b64>` */
export function hashPin(pin, iterations = ITERATIONS) {
  const salt = randomBytes(16)
  const hash = pbkdf2Sync(String(pin), salt, iterations, 32, 'sha256')
  return `pbkdf2_sha256$${iterations}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function pinMatches(pin, hash) {
  const parts = String(hash || '').split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256' || !(Number(parts[1]) >= 1)) return false
  const salt = Buffer.from(parts[2], 'base64')
  const expected = Buffer.from(parts[3], 'base64')
  if (!salt.length || !expected.length) return false
  const got = pbkdf2Sync(String(pin), salt, Number(parts[1]), expected.length, 'sha256')
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export class LauncherPin {
  /** `file()`: where the PIN's hash is kept (null: no system folder, nothing to keep it in). */
  constructor(file) {
    this.file = file
    this.failures = 0
    this.lockedUntil = 0
  }

  /** The saved hash; read each time, so a deleted file counts at once. */
  hash() {
    const file = this.file()
    if (!file) return null
    try {
      const { hash } = JSON.parse(fs.readFileSync(file, 'utf8'))
      return typeof hash === 'string' && hash.startsWith('pbkdf2_sha256$') ? hash : null
    } catch {
      return null
    }
  }

  get isSet() {
    return !!this.hash()
  }

  /** { ok } or { ok: false, reason: no_pin | locked | wrong_pin, seconds? }; 5 wrong tries lock it for a minute. */
  check(pin) {
    const hash = this.hash()
    if (!hash) return { ok: false, reason: 'no_pin' }
    if (Date.now() < this.lockedUntil) return { ok: false, reason: 'locked', seconds: Math.ceil((this.lockedUntil - Date.now()) / 1000) }
    if (pinMatches(String(pin ?? '').trim(), hash)) {
      this.failures = 0
      return { ok: true }
    }
    if (++this.failures >= MAX_TRIES) {
      this.failures = 0
      this.lockedUntil = Date.now() + LOCK_MS
    }
    return { ok: false, reason: 'wrong_pin' }
  }

  /** The first PIN (or a new one after the file was deleted). */
  create(pin) {
    if (this.isSet) return { ok: false, reason: 'already' }
    return this.save(pin)
  }

  /** A new PIN, given the current one. */
  change(current, pin) {
    if (!validPin(pin)) return { ok: false, reason: 'bad_pin' }
    const r = this.check(current)
    return r.ok ? this.save(pin) : r
  }

  save(pin) {
    if (!validPin(pin)) return { ok: false, reason: 'bad_pin' }
    const file = this.file()
    if (!file) return { ok: false, reason: 'no_root' }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ hash: hashPin(pin), changedAt: new Date().toISOString() }, null, 2))
    fs.renameSync(tmp, file)
    return { ok: true }
  }
}
