// The admin PIN asked before stopping the system or changing settings. The system checks it
// (php artisan repo:launcher-pin). While the database is down, the admins' PIN hashes kept from
// the last check are used: the same PBKDF2 hashes phones check offline (App\Support\OfflinePin).
import { pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { run } from './proc.js'

/** `pbkdf2_sha256$<iterations>$<salt b64>$<hash b64>` */
export function pinMatches(pin, hash) {
  const parts = String(hash || '').split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256' || !(Number(parts[1]) >= 1)) return false
  const salt = Buffer.from(parts[2], 'base64')
  const expected = Buffer.from(parts[3], 'base64')
  if (!salt.length || !expected.length) return false
  const got = pbkdf2Sync(String(pin), salt, Number(parts[1]), expected.length, 'sha256')
  return got.length === expected.length && timingSafeEqual(got, expected)
}

const MAX_TRIES = 5
const LOCK_MS = 60000

export class PinChecker {
  constructor({ getPhp, getApp, getHashes, setHashes }) {
    Object.assign(this, { getPhp, getApp, getHashes, setHashes })
    this.failures = 0
    this.lockedUntil = 0
  }

  /**
   * Resolves to { ok, name?, reason?, unchecked? }. reason: wrong_pin, not_admin, locked.
   * `unchecked`: nothing could check it (no database and no saved hashes yet, as on the very
   * first start), so it is let through.
   */
  async check(pin) {
    if (Date.now() < this.lockedUntil) return { ok: false, reason: 'locked', seconds: Math.ceil((this.lockedUntil - Date.now()) / 1000) }
    pin = String(pin ?? '').trim()
    let result = null
    const php = await this.getPhp()
    if (php && pin) {
      const { code, out } = await run(php, ['artisan', 'repo:launcher-pin', '--no-interaction'], { cwd: this.getApp(), input: `${pin}\n`, timeout: 30000 })
      const line = out.split(/\r?\n/).reverse().find((l) => l.startsWith('{'))
      let answer = null
      try {
        answer = line ? JSON.parse(line) : null
      } catch {
        answer = null
      }
      if (answer && (code === 0 || code === 1) && answer.reason !== 'unavailable') {
        result = answer.ok ? { ok: true, name: answer.name } : { ok: false, reason: answer.reason }
        if (answer.ok && Array.isArray(answer.hashes) && answer.hashes.length) this.setHashes(answer.hashes)
      }
    }
    if (!result) {
      // The system could not check it (database down, PHP missing): the saved hashes decide
      const hashes = this.getHashes()
      if (!hashes.length) return { ok: true, unchecked: true }
      result = pin && hashes.some((h) => pinMatches(pin, h)) ? { ok: true } : { ok: false, reason: 'wrong_pin' }
    }
    if (result.ok) this.failures = 0
    else if (++this.failures >= MAX_TRIES) {
      this.failures = 0
      this.lockedUntil = Date.now() + LOCK_MS
    }
    return result
  }
}
