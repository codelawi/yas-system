// After `npm run dist:mac`: puts the built app in the system's folder (next to START.bat),
// where it finds the system by itself. The old copy is replaced.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const release = path.join(here, '..', 'release')
const systemRoot = path.join(here, '..', '..')
const NAME = 'Equipment Repository.app'

const built = fs
  .readdirSync(release)
  .filter((dir) => dir.startsWith('mac'))
  .map((dir) => path.join(release, dir, NAME))
  .filter((app) => fs.existsSync(app))
  .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]

if (!built) {
  console.error(`No ${NAME} in ${release}`)
  process.exit(1)
}

const target = path.join(systemRoot, NAME)
fs.rmSync(target, { recursive: true, force: true })
execFileSync('ditto', [built, target]) // keeps the app's links and permissions
// Built here, so macOS has no reason to hold it back; clear the mark anyway in case it was copied in
execFileSync('xattr', ['-cr', target])
console.log(`Copied to ${target}`)
