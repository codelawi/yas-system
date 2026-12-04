// Windows' way of doing each step, as start/windows/start.ps1 does it: XAMPP's MySQL, and
// XAMPP's Apache in front of the system (http 80 + https 443 -> 127.0.0.1:8000).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { firstExisting, killTree, portOpen, powershell, processes, run, sleep, waitFor, which } from '../proc.js'

export const defaultXampp = 'C:\\xampp'

/** PowerShell text for a value: single quotes, with its own quotes doubled. */
const ps = (s) => `'${String(s).replace(/'/g, "''")}'`

/** Starts a program on its own, without a window, that keeps running after the launcher. */
function detach(file, args, cwd) {
  const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => {})
  child.unref()
  return child
}

export function phpCandidates() {
  const list = [which('php')]
  for (const base of ['C:\\', 'C:\\Program Files\\PHP']) {
    try {
      for (const d of fs.readdirSync(base)) {
        if (base === 'C:\\' ? /^php/i.test(d) : true) list.push(path.join(base, d, 'php.exe'))
      }
    } catch {
      /* not there */
    }
  }
  return list
}

export async function networkInfo() {
  const ips = []
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) ips.push(a.address)
  }
  const { out } = await powershell("(Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Dnscache\\Parameters' -Name EnableMDNS -ErrorAction SilentlyContinue).EnableMDNS", { timeout: 20000 })
  return { pcName: (process.env.COMPUTERNAME || os.hostname()).toLowerCase(), ips, mdnsOff: out.trim() === '0' }
}

export async function stopOldCopies() {
  for (const p of await processes()) {
    if (/^php(\.exe)?$/i.test(p.name) && /artisan"?\s+serve|resources[\\/]server\.php|[\\/]server\.php/i.test(p.command)) await killTree(p.pid)
  }
}

export async function startMysql(ctx, port) {
  const { out } = await powershell('(Get-Service -Name mysql -ErrorAction SilentlyContinue).Status', { timeout: 20000 })
  if (out.trim()) {
    const started = await powershell('Start-Service mysql -ErrorAction Stop', { timeout: 60000 })
    if (started.code !== 0) return { error: 'service', detail: started.out }
  } else {
    const mysqld = path.join(ctx.xampp, 'mysql', 'bin', 'mysqld.exe')
    if (!fs.existsSync(mysqld)) return { error: 'no_mysql' }
    detach(mysqld, [`--defaults-file=${path.join(ctx.xampp, 'mysql', 'bin', 'my.ini')}`, '--standalone'], ctx.xampp)
  }
  return (await waitFor(() => portOpen(port), 30)) ? {} : { error: 'slow' }
}

export function mysqlLogFile(ctx) {
  const dir = path.join(ctx.xampp, 'mysql', 'data')
  const named = path.join(dir, 'mysql_error.log')
  if (fs.existsSync(named)) return named
  try {
    const err = fs.readdirSync(dir).find((n) => n.endsWith('.err'))
    return err ? path.join(dir, err) : null
  } catch {
    return null
  }
}

export const opensslPath = (ctx) => firstExisting([path.join(ctx.xampp, 'apache', 'bin', 'openssl.exe'), which('openssl')])

export async function trustCa(ctx, caCrt, ask, thumb) {
  const check = await powershell(`(Test-Path ${ps(`Cert:\\LocalMachine\\Root\\${thumb}`)}) -or (Test-Path ${ps(`Cert:\\CurrentUser\\Root\\${thumb}`)})`, { timeout: 20000 })
  if (check.out.trim() === 'True') return 'trusted'
  if (!ask) return 'not_trusted'
  ctx.note('warn', 'cert_trust_ask_win', {}, 'Windows asks to install the certificate - click YES.')
  const { code } = await powershell(`Import-Certificate -FilePath ${ps(caCrt)} -CertStoreLocation Cert:\\CurrentUser\\Root -ErrorAction Stop | Out-Null`, { timeout: 300000 })
  return code === 0 ? 'trusted' : 'not_trusted'
}

/** The web ports, and UDP 5353 so phones can look up repo.local. Needs an administrator the first time. */
export async function firewall() {
  const rules = [
    ['Equipment Repository (port 80)', 'TCP', 80],
    ['Equipment Repository (port 443)', 'TCP', 443],
    ['Equipment Repository (name)', 'UDP', 5353],
  ]
  const script = rules
    .map(([name, proto, port]) =>
      `if (-not (Get-NetFirewallRule -DisplayName ${ps(name)} -ErrorAction SilentlyContinue)) { try { New-NetFirewallRule -DisplayName ${ps(name)} -Direction Inbound -Protocol ${proto} -LocalPort ${port} -Action Allow -Profile Any -ErrorAction Stop | Out-Null } catch { Write-Output 'NEED_ADMIN' } }`,
    )
    .join('\n')
  const { out } = await powershell(script, { timeout: 60000 })
  return out.includes('NEED_ADMIN') ? 'need_admin' : null
}

/* ---------------------------------------------------------------- Apache: XAMPP's, set to forward to the system */

export const apacheLogFile = (ctx) => path.join(ctx.xampp, 'apache', 'logs', 'error.log')

async function apacheService() {
  const { out } = await powershell("(Get-Service -Name 'Apache2.4' -ErrorAction SilentlyContinue).Status", { timeout: 20000 })
  return out.trim() || null
}

export async function apacheRunning() {
  const running = (await processes()).some((p) => /^httpd(\.exe)?$/i.test(p.name))
  return running && (await portOpen(80)) && (await portOpen(443))
}

/**
 * Turns on the modules XAMPP leaves off, includes our httpd-repo.conf, and writes it from
 * start/windows/apache-proxy.conf. Puts httpd.conf back if Apache refuses the result.
 */
async function configure(ctx) {
  const confDir = path.join(ctx.xampp, 'apache', 'conf')
  const httpdConf = path.join(confDir, 'httpd.conf')
  const repoConf = path.join(confDir, 'extra', 'httpd-repo.conf')
  const httpd = path.join(ctx.xampp, 'apache', 'bin', 'httpd.exe')
  if (!fs.existsSync(httpdConf)) return { error: 'no_xampp', detail: httpdConf }
  const template = path.join(ctx.root, 'start', 'windows', 'apache-proxy.conf')
  if (!fs.existsSync(template)) return { error: 'no_template', detail: template }
  const wantRepo = fs
    .readFileSync(template, 'utf8')
    .replaceAll('__APP__', ctx.app.replace(/\\/g, '/'))
    .replaceAll('127.0.0.1:8000', `127.0.0.1:${ctx.settings.appPort}`)
  const oldRepo = fs.existsSync(repoConf) ? fs.readFileSync(repoConf, 'utf8') : null
  const original = fs.readFileSync(httpdConf, 'utf8')
  const lines = original.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (let i = 0; i < lines.length; i++) {
    for (const m of ['proxy_module', 'proxy_http_module', 'ssl_module', 'socache_shmcb_module', 'headers_module']) {
      const hit = lines[i].match(new RegExp(`^\\s*#\\s*(LoadModule\\s+${m}\\s.*)$`))
      if (hit) lines[i] = hit[1]
    }
    const ssl = lines[i].match(/^\s*#\s*(Include\s+"?conf\/extra\/httpd-ssl\.conf"?\s*)$/)
    if (ssl) lines[i] = ssl[1]
  }
  if (!lines.some((l) => /httpd-repo\.conf/.test(l))) {
    let at = lines.findIndex((l) => /^\s*Include\s+"?conf\/extra\/httpd-(vhosts|ssl)\.conf/.test(l))
    if (at < 0) at = lines.length
    lines.splice(at, 0, '# Equipment Repository (START.bat)', 'Include "conf/extra/httpd-repo.conf"', '')
  }
  const newConf = lines.join('\r\n') + '\r\n'
  const changed = newConf !== original || oldRepo !== wantRepo
  if (changed) {
    if (!fs.existsSync(`${httpdConf}.before-repo`)) fs.copyFileSync(httpdConf, `${httpdConf}.before-repo`)
    fs.writeFileSync(repoConf, wantRepo)
    fs.writeFileSync(httpdConf, newConf)
    const test = await run(httpd, ['-t'], { cwd: path.join(ctx.xampp, 'apache'), timeout: 30000 })
    if (test.code !== 0) {
      fs.writeFileSync(httpdConf, original)
      if (oldRepo !== null) fs.writeFileSync(repoConf, oldRepo)
      else fs.rmSync(repoConf, { force: true })
      return { error: 'conf', detail: test.out }
    }
    ctx.note('ok', 'apache_conf_updated', {}, 'Apache settings updated.')
  }
  // start-server.bat / https-setup.ps1 use this marker too
  fs.writeFileSync(path.join(ctx.app, 'storage', 'https', 'apache-proxy.txt'), 'XAMPP Apache forwards to 127.0.0.1:8000 (written by START.bat).\r\n')
  return { changed, httpd }
}

export async function startApache(ctx, { newCert }) {
  const conf = await configure(ctx)
  if (conf.error) return conf
  const service = await apacheService()
  if (service) {
    if (conf.changed || newCert || service !== 'Running') {
      const r = await powershell("Restart-Service 'Apache2.4' -Force -ErrorAction Stop", { timeout: 60000 })
      if (r.code !== 0) return { error: 'service', detail: r.out }
    }
  } else if (conf.changed || newCert || !(await apacheRunning())) {
    const { out } = await powershell(
      "Get-NetTCPConnection -State Listen -LocalPort 80,443 -ErrorAction SilentlyContinue | ForEach-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName } | Where-Object { $_ -and $_ -ne 'httpd' } | Select-Object -Unique",
      { timeout: 30000 },
    )
    const others = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (others.length) return { error: 'port_busy', ports: '80/443', programs: others.join(', ') }
    await run('taskkill', ['/IM', 'httpd.exe', '/F'], { timeout: 15000 })
    await sleep(1000)
    detach(conf.httpd, [], path.join(ctx.xampp, 'apache'))
  }
  return (await waitFor(() => apacheRunning(), 20)) ? { bin: conf.httpd } : { error: 'slow' }
}

export async function stopApache() {
  // Apache as a Windows service needs an administrator to stop: it is left running (it only forwards)
  if (await apacheService()) return 'service'
  await run('taskkill', ['/IM', 'httpd.exe', '/F'], { timeout: 15000 })
  return null
}

/* ---------------------------------------------------------------- the system and the print station */

export const appServerEnv = () => ({}) // PHP's web server has no workers on Windows

export function keepAwake() {
  return null
}

export async function findBrowser() {
  const local = process.env.LOCALAPPDATA || ''
  const paths = [
    `${process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles || 'C:\\Program Files'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    local && `${local}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ]
  let file = firstExisting(paths)
  if (!file) {
    const { out } = await powershell("(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe' -ErrorAction SilentlyContinue).'(default)'", { timeout: 20000 })
    if (out.trim() && fs.existsSync(out.trim())) file = out.trim()
  }
  return file ? { app: file, name: 'Microsoft Edge' } : null
}

export async function openStation(browser, profile, args) {
  try {
    detach(browser.app, [`--user-data-dir=${profile}`, ...args])
    return true
  } catch {
    return false
  }
}

export async function closeStation(profile) {
  for (const p of await processes()) if (/msedge/i.test(p.name) && p.command.includes(profile) && !p.command.includes('--type=')) await killTree(p.pid)
}

export async function resolveName(host) {
  const { lookup } = await import('node:dns/promises')
  try {
    return (await lookup(host, { all: true, family: 4 })).map((a) => a.address)
  } catch {
    return []
  }
}
