// The Mac's way of doing each step, as start/macOS/START.command does it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { parsePmsetBatt, parseSleepDisabled } from '../device.js'
import { apacheAccessRule } from '../network.js'
import { alive, firstExisting, killTree, portOpen, processes, run, sleep, waitFor, which } from '../proc.js'

// Finder and login items start apps without Homebrew in the PATH
process.env.PATH = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin', process.env.PATH].join(':')

export const defaultXampp = '/Applications/XAMPP/xamppfiles'

/** Runs a command as administrator: macOS asks for the Mac password in its own window. */
export async function asAdmin(command, prompt) {
  const script = `do shell script ${JSON.stringify(command)}${prompt ? ` with prompt ${JSON.stringify(prompt)}` : ''} with administrator privileges`
  return run('osascript', ['-e', script], { timeout: 300000 })
}

export function phpCandidates() {
  const home = os.homedir()
  const list = [which('php'), '/opt/homebrew/bin/php', '/usr/local/bin/php', path.join(home, 'Library/Application Support/Herd/bin/php')]
  for (const base of ['/opt/homebrew/opt', '/usr/local/opt']) {
    try {
      for (const d of fs.readdirSync(base)) if (/^php(@[\d.]+)?$/.test(d)) list.push(path.join(base, d, 'bin', 'php'))
    } catch {
      /* no Homebrew here */
    }
  }
  try {
    for (const d of fs.readdirSync('/Applications/MAMP/bin/php')) if (d.startsWith('php8')) list.push(`/Applications/MAMP/bin/php/${d}/bin/php`)
  } catch {
    /* no MAMP */
  }
  list.push('/Applications/XAMPP/xamppfiles/bin/php')
  return list
}

/** This Mac's network name and IPv4 addresses. */
export async function networkInfo() {
  const { out } = await run('scutil', ['--get', 'LocalHostName'], { timeout: 5000 })
  const ips = []
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) ips.push(a.address)
  }
  return { pcName: out.trim().toLowerCase(), ips, mdnsOff: false }
}

/** Stops a copy of the system left running (a window closed without stopping it). */
export async function stopOldCopies(ctx) {
  const pidFile = path.join(ctx.runDir, 'httpd.pid')
  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    const proc = (await processes()).find((p) => p.pid === pid)
    if (proc && proc.command.includes(path.join(ctx.runDir, 'httpd.conf'))) {
      await killTree(pid)
      await sleep(1000)
    }
    fs.rmSync(pidFile, { force: true })
  }
  const { out } = await run('lsof', ['-nP', '-t', `-iTCP:${ctx.settings.appPort}`, '-sTCP:LISTEN'], { timeout: 10000 })
  const owners = out.split('\n').map(Number).filter(Boolean)
  const procs = await processes()
  for (const pid of owners) {
    const proc = procs.find((p) => p.pid === pid)
    if (proc && /server\.php|artisan serve/.test(proc.command)) {
      await killTree(pid)
      await sleep(1000)
    }
  }
}

/** Starts MySQL: XAMPP's (asks for the Mac password), Homebrew's or DBngin. */
export async function startMysql(ctx, port) {
  const xampp = path.join(ctx.xampp, 'xampp')
  if (fs.existsSync(xampp)) {
    ctx.note('warn', 'mysql_password', {}, 'Starting MySQL from XAMPP - macOS asks for your Mac password.')
    const { code, out } = await asAdmin(`'${xampp}' startmysql`)
    if (code !== 0) return { error: 'xampp', detail: out }
  } else if (which('brew')) {
    const { out } = await run('brew', ['services', 'list'], { timeout: 30000 })
    const service = out.split('\n').map((l) => l.split(/\s+/)[0]).find((n) => /^(mysql|mariadb)/.test(n))
    if (!service) return { error: 'no_mysql' }
    await run('brew', ['services', 'start', service], { timeout: 60000 })
  } else if (fs.existsSync('/Applications/DBngin.app')) {
    await run('open', ['-a', 'DBngin'])
    ctx.note('warn', 'mysql_dbngin', {}, 'DBngin is open: press Start next to MySQL.')
  } else {
    return { error: 'no_mysql' }
  }
  return (await waitFor(() => portOpen(port), 60)) ? {} : { error: 'slow' }
}

/** The MySQL error log, when this Mac lets us read it. */
export function mysqlLogFile(ctx) {
  const host = os.hostname().split('.')[0]
  const dirs = [path.join(ctx.xampp, 'var', 'mysql'), '/opt/homebrew/var/mysql', '/usr/local/var/mysql']
  for (const dir of dirs) {
    try {
      const names = fs.readdirSync(dir).filter((n) => n.endsWith('.err'))
      const name = names.find((n) => n.startsWith(host)) || names[0]
      if (name) {
        const file = path.join(dir, name)
        fs.accessSync(file, fs.constants.R_OK)
        return file
      }
    } catch {
      /* not there or not readable */
    }
  }
  return null
}

export const opensslPath = () => which('openssl') || firstExisting(['/usr/bin/openssl'])

/** Whether this Mac trusts our certificate authority; asks to trust it when `ask`. */
export async function trustCa(ctx, caCrt, ask) {
  if ((await run('security', ['verify-cert', '-c', caCrt], { timeout: 15000 })).code === 0) return 'trusted'
  if (!ask) return 'not_trusted'
  ctx.note('warn', 'cert_trust_ask', {}, 'macOS asks for your password to trust the certificate.')
  const keychain = path.join(os.homedir(), 'Library/Keychains/login.keychain-db')
  const { code } = await run('security', ['add-trusted-cert', '-r', 'trustRoot', '-k', keychain, caCrt], { timeout: 300000 })
  return code === 0 ? 'trusted' : 'not_trusted'
}

const FIREWALL = '/usr/libexec/ApplicationFirewall/socketfilterfw'

/**
 * macOS's firewall, when it is on: lets Apache and the launcher (which answers for repo.local)
 * receive connections. Apple's own programs are let in already. Asks for the Mac password once
 * (`ask`). Returns 'off', 'ok', 'need_admin', 'declined' or 'block_all'.
 */
export async function firewall(ctx, { ask, apps }) {
  const state = await run(FIREWALL, ['--getglobalstate'], { timeout: 10000 })
  if (!/enabled/i.test(state.out) || /disabled/i.test(state.out)) return 'off'
  const all = await run(FIREWALL, ['--getblockall'], { timeout: 10000 })
  if (/enabled/i.test(all.out) && !/disabled/i.test(all.out)) return 'block_all'
  const blocked = []
  for (const app of apps.filter((a) => a && !a.startsWith('/usr/') && !a.startsWith('/System/'))) {
    const r = await run(FIREWALL, ['--getappblocked', app], { timeout: 10000 })
    if (!/permitted|allowed/i.test(r.out)) blocked.push(app)
  }
  if (!blocked.length) return 'ok'
  if (!ask) return 'need_admin'
  const q = (a) => `'${a.replace(/'/g, "'\\''")}'`
  const { code } = await asAdmin(blocked.map((a) => `${FIREWALL} --add ${q(a)}; ${FIREWALL} --unblockapp ${q(a)}`).join('; '))
  return code === 0 ? 'ok' : 'declined'
}

/** Names of the connected networks by interface (en0...): Wi-Fi name, or the port's. */
export async function networkNames() {
  const names = new Map()
  const { out } = await run('networksetup', ['-listallhardwareports'], { timeout: 10000 })
  for (const block of out.split(/\n\s*\n/)) {
    const port = (block.match(/Hardware Port: (.+)/) || [])[1]
    const dev = (block.match(/Device: (\S+)/) || [])[1]
    if (!port || !dev) continue
    const kind = /Wi-?Fi|AirPort/i.test(port) ? 'wifi' : /iPhone|iPad|Android|RNDIS/i.test(port) ? 'phone' : /Ethernet|LAN|Thunderbolt Ethernet/i.test(port) ? 'ethernet' : 'other'
    let name = port
    if (kind === 'wifi') {
      const ssid = (await run('networksetup', ['-getairportnetwork', dev], { timeout: 10000 })).out.match(/Network: (.+)/)
      if (ssid) name = ssid[1].trim()
    }
    names.set(dev, { name, kind })
  }
  return names
}

/* ---------------------------------------------------------------- Apache: our own, with its own settings */

/** An Apache with https and proxy modules: macOS's own, Homebrew's or XAMPP's. */
function findApache(ctx) {
  for (const [bin, mods] of [
    ['/usr/sbin/httpd', '/usr/libexec/apache2'],
    ['/opt/homebrew/opt/httpd/bin/httpd', '/opt/homebrew/opt/httpd/lib/httpd/modules'],
    ['/usr/local/opt/httpd/bin/httpd', '/usr/local/opt/httpd/lib/httpd/modules'],
    [path.join(ctx.xampp, 'bin/httpd'), path.join(ctx.xampp, 'modules')],
  ]) {
    if (fs.existsSync(bin) && fs.existsSync(path.join(mods, 'mod_ssl.so')) && fs.existsSync(path.join(mods, 'mod_proxy_http.so'))) return { bin, mods }
  }
  return null
}

/** The Apache program this Mac uses (for its firewall). */
export const apacheBinary = (ctx) => findApache(ctx)?.bin || null

export function apacheConf(ctx, { mods, crt, key }) {
  const { httpPort, httpsPort, appPort } = ctx.settings
  const modules = ['mpm_prefork', 'unixd', 'authz_core', 'authz_host', 'headers', 'proxy', 'proxy_http', 'socache_shmcb', 'ssl']
    .filter((m) => fs.existsSync(path.join(mods, `mod_${m}.so`)))
    .map((m) => `LoadModule ${m}_module "${path.join(mods, `mod_${m}.so`)}"`)
  const proxy = [
    '    # A serial number with "/" (sent as %2F) must reach the system unchanged',
    '    AllowEncodedSlashes NoDecode',
    '    ProxyPreserveHost On',
    '    ProxyTimeout 600',
    `    ProxyPass / http://127.0.0.1:${appPort}/ nocanon`,
    `    ProxyPassReverse / http://127.0.0.1:${appPort}/`,
  ]
  return [
    '# Written by the launcher (and START.command) each time it starts - changes here are lost.',
    `# Answers phones on http (${httpPort}) and https (${httpsPort}) and forwards everything to the system,`,
    `# which runs on this Mac only (127.0.0.1:${appPort}).`,
    ...modules,
    '',
    `Listen ${httpPort}`,
    `Listen ${httpsPort}`,
    `ServerName ${ctx.name}.local`,
    `DefaultRuntimeDir "${ctx.runDir}"`,
    `PidFile "${path.join(ctx.runDir, 'httpd.pid')}"`,
    `ErrorLog "${path.join(ctx.runDir, 'apache-error.log')}"`,
    'LogLevel warn',
    'StartServers 2',
    'MinSpareServers 2',
    'MaxSpareServers 6',
    'MaxRequestWorkers 60',
    `SSLSessionCache "shmcb:${path.join(ctx.runDir, 'ssl_scache')}(512000)"`,
    '',
    `<VirtualHost *:${httpPort}>`,
    `    ServerName ${ctx.name}.local`,
    '    ServerAlias *',
    ...proxy,
    '</VirtualHost>',
    '',
    `<VirtualHost *:${httpsPort}>`,
    `    ServerName ${ctx.name}.local`,
    '    ServerAlias *',
    '    SSLEngine on',
    `    SSLCertificateFile "${crt}"`,
    `    SSLCertificateKeyFile "${key}"`,
    '    RequestHeader set X-Forwarded-Proto "https"',
    ...proxy,
    '</VirtualHost>',
    '',
    ...apacheAccessRule(appPort, ctx.access?.()),
  ].join('\n')
}

export const apacheLogFile = (ctx) => path.join(ctx.runDir, 'apache-error.log')

function apachePid(ctx) {
  try {
    return Number(fs.readFileSync(path.join(ctx.runDir, 'httpd.pid'), 'utf8').trim()) || null
  } catch {
    return null
  }
}

export async function apacheRunning(ctx) {
  return alive(apachePid(ctx)) && (await portOpen(ctx.settings.httpPort)) && (await portOpen(ctx.settings.httpsPort))
}

export async function startApache(ctx, { crt, key }) {
  const apache = findApache(ctx)
  if (!apache) return { error: 'no_apache' }
  const { httpPort, httpsPort } = ctx.settings
  if ((await portOpen(httpPort)) || (await portOpen(httpsPort))) {
    // Usually XAMPP's own Apache: the system brings its own, so XAMPP's is stopped (MySQL keeps running)
    if ((await processes()).some((p) => p.command.includes(path.join(ctx.xampp, 'bin/httpd')))) {
      ctx.note('warn', 'xampp_apache_stop', {}, "XAMPP's Apache uses ports 80/443 - stopping it (macOS asks for your password).")
      await asAdmin(`'${path.join(ctx.xampp, 'xampp')}' stopapache`)
      await sleep(2000)
    }
    if ((await portOpen(httpPort)) || (await portOpen(httpsPort))) return { error: 'port_busy', ports: `${httpPort}/${httpsPort}` }
  }
  fs.mkdirSync(ctx.runDir, { recursive: true })
  const conf = path.join(ctx.runDir, 'httpd.conf')
  fs.writeFileSync(conf, apacheConf(ctx, { mods: apache.mods, crt, key }))
  const test = await run(apache.bin, ['-t', '-f', conf], { timeout: 30000 })
  if (test.code !== 0) return { error: 'conf', detail: test.out }
  // Apache puts itself in the background and writes its pid file
  const started = await run(apache.bin, ['-f', conf], { timeout: 30000 })
  if (started.code !== 0) return { error: 'start', detail: started.out }
  if (!(await waitFor(() => apacheRunning(ctx), 20))) return { error: 'slow' }
  return { bin: apache.bin }
}

export async function stopApache(ctx) {
  const pid = apachePid(ctx)
  if (pid && alive(pid)) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      /* gone */
    }
    await waitFor(() => !alive(pid), 10)
  }
  fs.rmSync(path.join(ctx.runDir, 'httpd.pid'), { force: true })
}

/* ---------------------------------------------------------------- the system and the print station */

export const appServerEnv = () => ({ PHP_CLI_SERVER_WORKERS: '4' }) // several phones are served at once

/**
 * Keeps the Mac awake while the system's web server runs, even if the launcher is closed by
 * force (the launcher keeps it awake too, see device.js). Ends with the server.
 */
export function keepAwake(pid) {
  const child = spawn('caffeinate', ['-i', '-w', String(pid)], { stdio: 'ignore', detached: true })
  child.unref()
  return child
}

/* ---------------------------------------------------------------- the device (device.js) */

const PMSET = '/usr/bin/pmset'

export async function power() {
  const { out } = await run(PMSET, ['-g', 'batt'], { timeout: 10000 })
  return parsePmsetBatt(out)
}

/**
 * Closing the lid: macOS sleeps unless sleep is turned off for the whole Mac
 * ("pmset -a disablesleep 1"), which needs an administrator. A narrow rule, made once with the
 * Mac password, lets this user run exactly these two commands without a password afterwards.
 */
const sudoersFile = () => `/etc/sudoers.d/equipment-repository-${os.userInfo().username.replace(/[^A-Za-z0-9_-]/g, '_')}`

export async function lidReady() {
  if (!fs.existsSync(sudoersFile())) return false
  // -n: never ask; fails without the rule
  return (await run('/usr/bin/sudo', ['-n', '-l', PMSET, '-a', 'disablesleep', '1'], { timeout: 10000 })).code === 0
}

export async function lidAllow(prompt) {
  const user = os.userInfo().username
  if (!/^[A-Za-z0-9._-]+$/.test(user)) return false
  const rule = `${user} ALL=(root) NOPASSWD: ${PMSET} -a disablesleep 1, ${PMSET} -a disablesleep 0`
  // Checked by visudo before it is put in place: a broken rule would lock sudo
  const command = `t=$(/usr/bin/mktemp) && printf '%s\\n' '${rule}' > "$t" && /usr/sbin/visudo -cf "$t" >/dev/null && /usr/bin/install -m 0440 -o root -g wheel "$t" '${sudoersFile()}'; r=$?; rm -f "$t"; exit $r`
  const { code } = await asAdmin(command, prompt)
  return code === 0 && (await lidReady())
}

/** { disablesleep: 0 | 1 }: what to put back. */
export async function lidGet() {
  const { code, out } = await run(PMSET, ['-g'], { timeout: 10000 })
  return code === 0 ? { disablesleep: parseSleepDisabled(out) } : null
}

/** 'stay_on' (sleep off, the lid does nothing) or what lidGet() gave. */
export async function lidSet(value) {
  const n = value === 'stay_on' ? 1 : value?.disablesleep ? 1 : 0
  return (await run('/usr/bin/sudo', ['-n', PMSET, '-a', 'disablesleep', String(n)], { timeout: 15000 })).code === 0
}

/** macOS installs its updates when asked: nothing waits for a restart by itself. */
export const updatesPending = async () => null

export function findBrowser() {
  for (const app of ['Microsoft Edge', 'Google Chrome']) {
    for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const file = path.join(dir, `${app}.app`)
      if (fs.existsSync(file)) return { app: file, name: app }
    }
  }
  return null
}

export async function openStation(browser, profile, args) {
  // -n with its own profile: a copy of the browser of its own, the one you browse with is not touched
  const { code } = await run('open', ['-na', browser.app, '--args', `--user-data-dir=${profile}`, ...args], { timeout: 30000 })
  return code === 0
}

export async function closeStation(profile) {
  for (const p of await processes()) if (p.command.includes(`--user-data-dir=${profile}`) && !p.command.includes('--type=')) await killTree(p.pid)
}

export async function openUrl(url) {
  await run('open', [url])
}

export async function resolveName(host) {
  const { lookup } = await import('node:dns/promises')
  try {
    return (await lookup(host, { all: true, family: 4 })).map((a) => a.address)
  } catch {
    return []
  }
}
