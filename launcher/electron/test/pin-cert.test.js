import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LauncherPin, hashPin, pinMatches, validPin } from '../pin.js'
import { certFiles, certNames, certProblem, coveredNames, ensureCertificate } from '../cert.js'

// The same format the system's PHP makes for phones (App\Support\OfflinePin), for the PIN 4821
const PHP_HASH = 'pbkdf2_sha256$20000$c2FsdHNhbHQxMjM0NTY3OA==$TRdz7FCLNFCLEQL4eOkDwiVMNTzaIaZK3aeJA543GjE='

test('PIN hashes: made and checked', () => {
  assert.ok(pinMatches('4821', PHP_HASH))
  assert.ok(!pinMatches('4822', PHP_HASH))
  assert.ok(!pinMatches('4821', 'bcrypt$whatever'))
  assert.ok(!pinMatches('4821', ''))
  assert.ok(!pinMatches('4821', 'pbkdf2_sha256$0$c2FsdA==$aGFzaA=='))
  const hash = hashPin('2580', 1000)
  assert.ok(pinMatches('2580', hash))
  assert.ok(!pinMatches('2581', hash))
  assert.notEqual(hashPin('2580', 1000), hash) // a new salt each time
})

test('PIN rule: digits only, 4 to 8', () => {
  for (const ok of ['1234', '00000000', '271828']) assert.ok(validPin(ok), ok)
  for (const bad of ['123', '123456789', '12a4', ' 1234', '', null, undefined, '١٢٣٤']) assert.ok(!validPin(bad), String(bad))
})

test("the launcher's PIN: made once, checked, changed, locked after 5 wrong tries, made again once its file is gone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-pin-'))
  const file = path.join(dir, 'launcher', 'pin.json')
  const pin = new LauncherPin(() => file)
  assert.equal(pin.isSet, false)
  assert.deepEqual(pin.check('1234'), { ok: false, reason: 'no_pin' })
  assert.deepEqual(pin.create('12'), { ok: false, reason: 'bad_pin' })
  assert.deepEqual(pin.create('2580'), { ok: true })
  assert.equal(pin.isSet, true)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('2580')) // only its hash is kept
  assert.deepEqual(pin.create('1111'), { ok: false, reason: 'already' })
  assert.deepEqual(pin.check('2580'), { ok: true })
  assert.deepEqual(pin.check('0000'), { ok: false, reason: 'wrong_pin' })

  assert.deepEqual(pin.change('0000', '1357'), { ok: false, reason: 'wrong_pin' })
  assert.deepEqual(pin.change('2580', 'abcd'), { ok: false, reason: 'bad_pin' })
  assert.deepEqual(pin.change('2580', '1357'), { ok: true })
  assert.deepEqual(pin.check('2580'), { ok: false, reason: 'wrong_pin' })
  assert.deepEqual(pin.check('1357'), { ok: true })

  for (let i = 0; i < 5; i++) assert.equal(pin.check('9999').reason, 'wrong_pin')
  const locked = pin.check('1357')
  assert.equal(locked.reason, 'locked')
  assert.ok(locked.seconds > 50)

  // Forgotten: the file is deleted, and a new PIN can be made
  fs.rmSync(file)
  assert.equal(pin.isSet, false)
  assert.deepEqual(pin.create('4444'), { ok: true })
  pin.lockedUntil = 0
  assert.deepEqual(pin.check('4444'), { ok: true })
  // A broken file counts as no PIN
  fs.writeFileSync(file, '{ broken')
  assert.equal(pin.isSet, false)
  // No system folder: nowhere to keep it
  assert.deepEqual(new LauncherPin(() => null).create('1234'), { ok: false, reason: 'no_root' })
})

test('certificate names: repo.local first, this computer and its addresses', () => {
  const names = certNames({ name: 'repo', pcName: 'REPO', ips: ['172.20.10.2', '127.0.0.1'] })
  assert.equal(names[0], 'DNS:repo.local')
  assert.ok(names.includes('DNS:REPO.local'))
  assert.ok(names.includes('IP:192.168.137.1'))
  assert.equal(names.filter((n) => n === 'IP:127.0.0.1').length, 1)
  assert.deepEqual(coveredNames({ subjectAltName: 'DNS:repo.local, IP Address:172.20.10.2' }), ['DNS:repo.local', 'IP:172.20.10.2'])
})

const openssl = ['/usr/bin/openssl', '/opt/homebrew/bin/openssl', '/usr/local/bin/openssl'].find((p) => fs.existsSync(p))

test('certificate: made once, made again only when something changed', { skip: !openssl && 'no openssl here' }, async () => {
  const httpsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-cert-'))
  const names = certNames({ name: 'repo', pcName: 'test-pc', ips: ['10.1.2.3'] })
  assert.equal(certProblem(certFiles(httpsDir), names, '10.1.2.3'), 'missing')

  const first = await ensureCertificate({ httpsDir, openssl, names, mainIp: '10.1.2.3', name: 'repo' })
  assert.equal(first.newCa, true)
  assert.equal(first.newCert, true)
  const out = execFileSync(openssl, ['x509', '-in', first.files.crt, '-noout', '-text'], { env: { ...process.env, OPENSSL_CONF: '' } }).toString()
  assert.match(out, /DNS:repo\.local/)
  assert.match(out, /IP Address:10\.1\.2\.3/)

  const again = await ensureCertificate({ httpsDir, openssl, names, mainIp: '10.1.2.3', name: 'repo' })
  assert.equal(again.newCa, false)
  assert.equal(again.newCert, false)

  // a new address on this network: a new certificate from the same authority
  const moved = await ensureCertificate({ httpsDir, openssl, names: [...names, 'IP:10.9.9.9'], mainIp: '10.9.9.9', name: 'repo' })
  assert.equal(moved.newCa, false)
  assert.equal(moved.problem, 'missing IP:10.9.9.9')
  assert.equal(certProblem(certFiles(httpsDir), names, '10.9.9.9'), null)
})
