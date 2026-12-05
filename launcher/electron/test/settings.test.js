import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, cleanPatch, findSystemRoot, loadSettings, pinFile, saveSettings, settingsFile } from '../settings.js'
import { newAppKey, readEnv, writeEnv } from '../proc.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-test-'))

test('settings: defaults, saved and read back', () => {
  const root = tmp()
  const file = settingsFile(root)
  assert.deepEqual(loadSettings(file), DEFAULTS)
  saveSettings(file, { ...DEFAULTS, appPort: 8001, lang: 'en' })
  const s = loadSettings(file)
  assert.equal(s.appPort, 8001)
  assert.equal(s.lang, 'en')
  assert.equal(s.httpPort, 80)
  fs.writeFileSync(file, '{ broken')
  assert.deepEqual(loadSettings(file), DEFAULTS)
})

test('settings: older ones lose the admin PINs, and the hotspot switch becomes the chosen network', () => {
  const root = tmp()
  const file = settingsFile(root)
  saveSettings(file, { lang: 'en', adminPins: ['pbkdf2_sha256$1$a$b'], hotspotOnStart: true, network: '' })
  const s = loadSettings(file)
  assert.equal(s.network, 'hotspot')
  assert.equal('adminPins' in s, false)
  assert.equal('hotspotOnStart' in s, false)
  saveSettings(file, { hotspotOnStart: true, network: 'en0' })
  assert.equal(loadSettings(file).network, 'en0') // a network already chosen stays
  assert.equal(pinFile(root), path.join(path.dirname(file), 'pin.json'))
})

test('settings: only known keys with the right type are taken from the screen', () => {
  assert.deepEqual(cleanPatch({ appPort: '8001', httpPort: 70000, openAtLogin: 0, phpPath: '  /usr/bin/php ', lang: 'fr', adminPins: ['x'], trustAskedFor: 'y', other: 1 }), {
    appPort: 8001,
    openAtLogin: false,
    phpPath: '/usr/bin/php',
  })
  assert.deepEqual(cleanPatch(null), {})
})

test('the system folder is found upward from the launcher', () => {
  const root = tmp()
  fs.mkdirSync(path.join(root, 'backend'))
  fs.writeFileSync(path.join(root, 'backend', 'artisan'), '')
  const deep = path.join(root, 'launcher', 'release', 'mac-arm64')
  fs.mkdirSync(deep, { recursive: true })
  assert.equal(findSystemRoot([null, '/nowhere/at/all', deep]), path.resolve(root))
  assert.equal(findSystemRoot([os.tmpdir()]), null)
})

test('.env: values changed in place, added when missing, read back the same', () => {
  const dir = tmp()
  const file = path.join(dir, '.env')
  fs.writeFileSync(file, 'APP_NAME="Equipment Repository"\r\nDB_HOST=127.0.0.1\r\n# a comment\r\nDB_PASSWORD=\r\nAPP_URL=http://x # note\r\n')
  writeEnv(file, { DB_HOST: 'localhost', DB_PASSWORD: 'p a$s"w#\\rd', DB_PORT: '3307' })
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes('# a comment\r\n'))
  assert.ok(text.includes('DB_HOST=localhost\r\n'))
  assert.ok(text.endsWith('DB_PORT=3307\r\n'))
  const env = readEnv(file)
  assert.equal(env.APP_NAME, 'Equipment Repository')
  assert.equal(env.DB_HOST, 'localhost')
  assert.equal(env.DB_PASSWORD, 'p a$s"w#\\rd')
  assert.equal(env.DB_PORT, '3307')
  assert.equal(env.APP_URL, 'http://x')
  assert.deepEqual(readEnv(path.join(dir, 'missing')), {})
})

test('.env: APP_KEY written as artisan writes it, in its empty line or added', () => {
  const dir = tmp()
  const file = path.join(dir, '.env')
  const key = newAppKey()
  assert.match(key, /^base64:[A-Za-z0-9+/]{43}=$/)
  assert.equal(Buffer.from(key.slice(7), 'base64').length, 32)
  assert.notEqual(newAppKey(), key)
  fs.writeFileSync(file, 'APP_NAME="Equipment Repository"\r\nAPP_KEY=\r\nAPP_DEBUG=false\r\n')
  assert.equal(readEnv(file).APP_KEY, '')
  writeEnv(file, { APP_KEY: key }, { raw: true })
  assert.equal(fs.readFileSync(file, 'utf8'), `APP_NAME="Equipment Repository"\r\nAPP_KEY=${key}\r\nAPP_DEBUG=false\r\n`)
  assert.equal(readEnv(file).APP_KEY, key)
  // no APP_KEY line at all: added at the end
  fs.writeFileSync(file, 'APP_NAME=x\n')
  writeEnv(file, { APP_KEY: key }, { raw: true })
  assert.equal(fs.readFileSync(file, 'utf8'), `APP_NAME=x\nAPP_KEY=${key}\n`)
  // a quoted key counts as there (it is never replaced)
  fs.writeFileSync(file, `APP_KEY="${key}"\n`)
  assert.equal(readEnv(file).APP_KEY, key)
})
