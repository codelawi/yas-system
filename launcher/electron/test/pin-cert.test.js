import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PinChecker, pinMatches } from '../pin.js'
import { certFiles, certNames, certProblem, coveredNames, ensureCertificate } from '../cert.js'

// Made by the system's PHP (App\Support\OfflinePin) for the PIN 4821
const PHP_HASH = 'pbkdf2_sha256$20000$c2FsdHNhbHQxMjM0NTY3OA==$TRdz7FCLNFCLEQL4eOkDwiVMNTzaIaZK3aeJA543GjE='

test('PIN hashes made by the system are checked the same way', () => {
  assert.ok(pinMatches('4821', PHP_HASH))
  assert.ok(!pinMatches('4822', PHP_HASH))
  assert.ok(!pinMatches('4821', 'bcrypt$whatever'))
  assert.ok(!pinMatches('4821', ''))
  assert.ok(!pinMatches('4821', 'pbkdf2_sha256$0$c2FsdA==$aGFzaA=='))
})

test('PIN checker without the system: the saved hashes decide, then a short lock', async () => {
  let hashes = []
  const checker = new PinChecker({ getPhp: async () => null, getApp: () => '/', getHashes: () => hashes, setHashes: (h) => (hashes = h) })
  assert.deepEqual(await checker.check('1'), { ok: true, unchecked: true }) // nothing to check against yet
  hashes = [PHP_HASH]
  assert.deepEqual(await checker.check('4821'), { ok: true })
  for (let i = 0; i < 4; i++) assert.equal((await checker.check('0000')).reason, 'wrong_pin')
  assert.equal((await checker.check('0000')).reason, 'wrong_pin') // the fifth
  const locked = await checker.check('4821')
  assert.equal(locked.reason, 'locked')
  assert.ok(locked.seconds > 50)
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
