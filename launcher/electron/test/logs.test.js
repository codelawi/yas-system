import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LogHub, apacheDate, deleteOldFiles, laravelDate, parseApache, parseLaravel, parseMysql, parsePhpServer, trimOldLines } from '../logs.js'
import { knownError } from '../knownErrors.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-test-'))

test('Laravel lines: time in UTC, level, text', () => {
  const e = parseLaravel('[2026-12-04 07:47:11] local.ERROR: SQLSTATE[HY000] [2002] Connection refused {"exception":"x"}')
  assert.equal(e.time, Date.UTC(2026, 11, 4, 7, 47, 11))
  assert.equal(e.level, 'error')
  assert.match(e.text, /^SQLSTATE/)
  assert.equal(parseLaravel('[2026-12-04 07:47:11] production.WARNING: slow').level, 'warn')
  assert.equal(parseLaravel('#0 /var/www/vendor/x.php(12): foo()'), null) // a stack trace line
})

test('Apache lines', () => {
  const e = parseApache('[Fri Dec 04 10:27:05.123456 2026] [ssl:warn] [pid 123:tid 456] AH01909: server certificate does NOT include an ID')
  assert.equal(e.level, 'warn')
  assert.match(e.text, /^AH01909/)
  assert.equal(new Date(e.time).getFullYear(), 2026)
  assert.equal(parseApache('[Fri Dec 04 10:27:05 2026] [core:error] [pid 1] [client 1.2.3.4:5] File does not exist').text, 'File does not exist')
  assert.equal(parseApache('just text'), null)
  assert.equal(typeof apacheDate('[Fri Dec 04 10:27:05.1 2026] [mpm_prefork:notice] [pid 1] ready'), 'number')
})

test('MySQL / MariaDB lines', () => {
  const a = parseMysql('2026-12-04 10:27:05 0 [ERROR] InnoDB: Unable to lock ./ibdata1 error: 35')
  assert.equal(a.level, 'error')
  assert.match(a.text, /^InnoDB/)
  const b = parseMysql('2026-12-04T10:27:05.123456Z 0 [Warning] [MY-010068] [Server] CA certificate is self signed.')
  assert.equal(b.level, 'warn')
  assert.equal(b.text, 'CA certificate is self signed.')
  assert.equal(parseMysql('261204 10:27:05 mysqld_safe Starting'), null)
})

test('PHP server: requests hidden, server errors and PHP errors shown', () => {
  assert.deepEqual(parsePhpServer('[Fri Dec  4 10:27:05 2026] 127.0.0.1:50000 Accepted'), { hidden: true })
  assert.deepEqual(parsePhpServer('[Fri Dec  4 10:27:05 2026] 127.0.0.1:50000 [200]: GET /api/items'), { hidden: true })
  assert.deepEqual(parsePhpServer('[1234] [Fri Dec  4 10:27:05 2026] 127.0.0.1:50000 [500]: POST /api/items'), { level: 'error', text: '500 POST /api/items' })
  assert.equal(parsePhpServer('PHP Fatal error:  Uncaught Error: x in /a.php:3').level, 'error')
  assert.equal(parsePhpServer('PHP Deprecated:  foo').level, 'warn')
  assert.equal(parsePhpServer('[Fri Dec  4 10:27:05 2026] Failed to listen on 127.0.0.1:8000 (reason: Address already in use)').level, 'error')
  assert.equal(parsePhpServer('   '), null)
})

test('known errors', () => {
  assert.equal(knownError('SQLSTATE[HY000] [1045] Access denied for user root'), 'db_access')
  assert.equal(knownError('(OS 10048)Only one usage of each socket address'), 'port_busy')
  assert.equal(knownError("PHP Warning:  require(C:\\sys\\backend/vendor/autoload.php): Failed to open stream: No such file or directory"), 'vendor_missing')
  assert.equal(knownError('Allowed memory size of 134217728 bytes exhausted'), 'memory')
  assert.equal(knownError('all good'), null)
})

test('hub: entries tagged with the known error, the system output only when it matters', () => {
  const hub = new LogHub()
  const seen = []
  hub.on('entry', (e) => seen.push(e))
  hub.add({ source: 'laravel', level: 'error', text: 'SQLSTATE[HY000] [2002] Connection refused' })
  hub.appLine('[Fri Dec  4 10:27:05 2026] 127.0.0.1:50000 [200]: GET /')
  hub.appLine('[Fri Dec  4 10:27:05 2026] 127.0.0.1:50000 [502]: GET /api/x')
  assert.equal(seen.length, 2)
  assert.equal(seen[0].known, 'db_refused')
  assert.equal(seen[1].text, '502 GET /api/x')
  assert.ok(seen[1].id > seen[0].id)
})

test('hub: following a file, with stack traces as details', async () => {
  const dir = tmp()
  const file = path.join(dir, 'laravel.log')
  const now = new Date()
  const stamp = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')} ${now.toISOString().slice(11, 19)}`
  fs.writeFileSync(file, `[2020-01-01 00:00:00] local.ERROR: too old for the history\n[${stamp}] local.ERROR: first\n#0 trace line\n#1 trace line\n`)
  const hub = new LogHub()
  const seen = []
  hub.on('entry', (e) => seen.push(e))
  hub.follow('laravel', file, parseLaravel)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].text, 'first')
  assert.equal(seen[0].detail, '#0 trace line\n#1 trace line')
  fs.appendFileSync(file, `[${stamp}] local.WARNING: second\n`)
  await new Promise((r) => setTimeout(r, 2600)) // read each second, a line is complete 1.2s later
  hub.stopFollowing()
  assert.equal(seen.length, 2)
  assert.equal(seen[1].level, 'warn')
})

test('old log files are deleted, recent ones kept', () => {
  const dir = tmp()
  const old = path.join(dir, 'launcher-2020-01-01.log')
  const recent = path.join(dir, 'launcher-today.log')
  const other = path.join(dir, 'notes.txt')
  for (const f of [old, recent, other]) fs.writeFileSync(f, 'x')
  const longAgo = new Date(Date.now() - 40 * 86400000)
  fs.utimesSync(old, longAgo, longAgo)
  fs.utimesSync(other, longAgo, longAgo)
  assert.equal(deleteOldFiles(dir), 1)
  assert.ok(!fs.existsSync(old))
  assert.ok(fs.existsSync(recent))
  assert.ok(fs.existsSync(other)) // only .log files
})

test('old entries are cut from the start of a growing log', () => {
  const dir = tmp()
  const file = path.join(dir, 'laravel.log')
  const now = Date.UTC(2026, 11, 4, 12)
  fs.writeFileSync(file, ['[2026-10-01 10:00:00] local.ERROR: old', '#0 its trace', '[2026-11-20 10:00:00] local.ERROR: recent', '#0 kept trace', ''].join('\n'))
  const removed = trimOldLines(file, laravelDate, 30, now)
  assert.ok(removed > 0)
  assert.equal(fs.readFileSync(file, 'utf8'), '[2026-11-20 10:00:00] local.ERROR: recent\n#0 kept trace\n')
  assert.equal(trimOldLines(file, laravelDate, 30, now), 0) // nothing more to cut

  // all old: emptied; no dates at all: left alone
  fs.writeFileSync(file, '[2026-01-01 10:00:00] local.INFO: old\n')
  trimOldLines(file, laravelDate, 30, now)
  assert.equal(fs.readFileSync(file, 'utf8'), '')
  fs.writeFileSync(file, 'no dates here\n')
  assert.equal(trimOldLines(file, laravelDate, 30, now), 0)
  assert.equal(fs.readFileSync(file, 'utf8'), 'no dates here\n')
})
