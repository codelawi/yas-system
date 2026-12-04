import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compareVersions, packageRoot, parseVersion, readVersion, releaseInfo, sha256, swapIn, swapList, swapOut } from '../updater.js'
import { setStationPrinter, stickyState } from '../station.js'

test('versions: compared part by part, a test version before its release', () => {
  assert.deepEqual(parseVersion('v1.4.0'), { major: 1, minor: 4, patch: 0, pre: '' })
  assert.equal(parseVersion('1.4'), null)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('v1.4.0', '1.4.0'), 0)
  assert.equal(compareVersions('1.4.0-rc.1', '1.4.0'), -1)
  assert.equal(compareVersions('1.4.0-rc.10', '1.4.0-rc.9'), 1)
  assert.equal(compareVersions('1.0.0', null), 1)
})

test('a release: its package, the package checksum and the launcher', () => {
  const info = releaseInfo({
    tag_name: 'v1.4.0',
    name: 'v1.4.0',
    body: 'notes',
    published_at: '2026-12-01T10:00:00Z',
    assets: [
      { id: 1, name: 'equipment-repository-v1.4.0.zip', size: 100, url: 'https://api.github.com/a/1' },
      { id: 2, name: 'equipment-repository-v1.4.0.zip.sha256', size: 90, url: 'https://api.github.com/a/2' },
      { id: 3, name: 'Equipment Repository.exe', size: 50, url: 'https://api.github.com/a/3' },
    ],
  })
  assert.equal(info.version, '1.4.0')
  assert.equal(info.zip.id, 1)
  assert.equal(info.sha.id, 2)
  assert.equal(info.exe.id, 3)
  assert.equal(releaseInfo({ tag_name: 'latest' }), null)
  assert.equal(releaseInfo({ tag_name: 'v2.0.0', assets: [] }).zip, undefined)
})

/** A system folder and a new package beside it, in a temporary folder. */
function makeTree(spec, base) {
  for (const [rel, content] of Object.entries(spec)) {
    const file = path.join(base, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

function readTree(base) {
  const out = {}
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      if (fs.statSync(p).isDirectory()) walk(p)
      else out[path.relative(base, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8')
    }
  }
  walk(base)
  return out
}

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-update-'))
  const root = path.join(tmp, 'system')
  const before = {
    VERSION: '1.3.0\n',
    'START.bat': 'old start',
    'backend/artisan': 'old artisan',
    'backend/.env': 'DB_PASSWORD=secret',
    'backend/storage/app/data.txt': 'the data',
    'backend/app/Old.php': 'removed in the new version',
    'backend/vendor/lib.php': 'old lib',
    'start/windows/setup.bat': 'old setup',
    'Equipment Repository.exe': 'the launcher',
    'my-notes.txt': 'not ours',
  }
  makeTree(before, root)
  const pkgDir = path.join(root, '.update', 'new', 'equipment-repository-v1.4.0')
  makeTree(
    {
      VERSION: '1.4.0\n',
      'START.bat': 'new start',
      'backend/artisan': 'new artisan',
      'backend/.env': 'should never be used',
      'backend/storage/app/.gitignore': '*',
      'backend/app/New.php': 'new',
      'backend/vendor/lib.php': 'new lib',
      'start/windows/setup.bat': 'new setup',
      'docs/guide.md': 'new folder',
    },
    pkgDir,
  )
  const journal = { pkg: packageRoot(path.join(root, '.update', 'new')), oldDir: path.join(root, '.update', 'old'), entries: [], phase: 'swap' }
  return { tmp, root, before, journal }
}

test('update: the package replaces the program, never .env, storage or other files', async () => {
  const { tmp, root, before, journal } = setup()
  assert.equal(journal.pkg, path.join(root, '.update', 'new', 'equipment-repository-v1.4.0'))
  assert.deepEqual(swapList(journal.pkg), ['START.bat', 'VERSION', 'backend/app', 'backend/artisan', 'backend/vendor', 'docs', 'start'])
  await swapIn(root, journal, () => {})
  const after = readTree(root)
  assert.equal(readVersion(root), '1.4.0')
  assert.equal(after['backend/.env'], 'DB_PASSWORD=secret')
  assert.equal(after['backend/storage/app/data.txt'], 'the data')
  assert.equal(after['backend/app/New.php'], 'new')
  assert.equal(after['backend/app/Old.php'], undefined) // the folder is the new one
  assert.equal(after['Equipment Repository.exe'], 'the launcher')
  assert.equal(after['my-notes.txt'], 'not ours')
  assert.equal(after['docs/guide.md'], 'new folder')
  // ...and undone: exactly as before
  await swapOut(root, journal, path.join(root, '.update', 'trash'))
  const back = readTree(root)
  for (const [rel, content] of Object.entries(before)) assert.equal(back[rel], content, rel)
  assert.equal(back['docs/guide.md'], undefined)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('update: a crash in the middle of a move is undone too', async () => {
  const { tmp, root, before, journal } = setup()
  await swapIn(root, journal, () => {})
  // As if the launcher stopped right after moving backend/vendor out, before the new one went in
  const vendor = journal.entries.find((e) => e.rel === 'backend/vendor')
  fs.renameSync(path.join(root, 'backend', 'vendor'), path.join(journal.pkg, 'backend', 'vendor'))
  vendor.state = 'out'
  for (const e of journal.entries.slice(journal.entries.indexOf(vendor) + 1)) {
    fs.renameSync(path.join(root, e.rel), path.join(journal.pkg, e.rel))
    if (e.had) fs.renameSync(path.join(journal.oldDir, e.rel), path.join(root, e.rel))
  }
  journal.entries = journal.entries.slice(0, journal.entries.indexOf(vendor) + 1)
  await swapOut(root, journal, path.join(root, '.update', 'trash'))
  const back = readTree(root)
  for (const [rel, content] of Object.entries(before)) assert.equal(back[rel], content, rel)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('checksum of the downloaded package', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-sha-')), 'x.zip')
  fs.writeFileSync(file, 'abc')
  assert.equal(await sha256(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('print station: the chosen printer goes first in the profile, the rest is kept', () => {
  const state = JSON.parse(stickyState(JSON.stringify({ version: 2, mediaSize: { name: 'ISO_A5' }, recentDestinations: [{ id: 'Old', origin: 'local' }] }), 'HP_A5'))
  assert.deepEqual(state.recentDestinations.map((d) => d.id), ['HP_A5', 'Old'])
  assert.equal(state.selectedDestinationId, 'HP_A5')
  assert.deepEqual(state.mediaSize, { name: 'ISO_A5' })
  assert.equal(JSON.parse(stickyState('not json', 'X')).recentDestinations.length, 1)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-station-'))
  assert.equal(setStationPrinter(profile, 'HP_A5'), true)
  assert.equal(setStationPrinter(profile, 'HP_A5'), false) // already so: the file is left alone
  const prefs = JSON.parse(fs.readFileSync(path.join(profile, 'Default', 'Preferences'), 'utf8'))
  assert.equal(JSON.parse(prefs.printing.print_preview_sticky_settings.appState).selectedDestinationId, 'HP_A5')
  fs.rmSync(profile, { recursive: true, force: true })
})
