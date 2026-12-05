// Windows' way of doing each step, as start/windows/start.ps1 does it: XAMPP's MySQL, and
// XAMPP's Apache in front of the system (http 80 + https 443 -> 127.0.0.1:8000).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parsePowercfgLid, parseWinPower } from '../device.js'
import { apacheAccessRule } from '../network.js'
import { encodePowershell, firstExisting, killTree, portOpen, powershell, processes, run, sleep, waitFor, which } from '../proc.js'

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

/**
 * Runs a script as administrator: Windows asks first (the UAC window). Resolves to false when
 * the question was turned down.
 */
export async function asAdmin(script) {
  const encoded = encodePowershell(script)
  const { out } = await powershell(
    `try { Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}' -ErrorAction Stop; 'DONE' } catch { 'DECLINED' }`,
    { timeout: 300000 },
  )
  return out.includes('DONE')
}

/**
 * Lets phones in: Apache's web ports (for XAMPP's Apache only, so nothing is open while the
 * system is stopped) and UDP 5353, where phones ask for repo.local. Made once, as administrator
 * (`ask`: Windows may ask now; at boot nobody is there to answer).
 * Returns 'ok', 'need_admin' or 'declined'.
 */
export async function firewall(ctx, { ask }) {
  const httpd = path.join(ctx.xampp, 'apache', 'bin', 'httpd.exe')
  const rules = [
    ['Equipment Repository - Apache', `-Protocol TCP -LocalPort 80,443 -Program ${ps(httpd)}`],
    ['Equipment Repository - repo.local', '-Protocol UDP -LocalPort 5353'],
  ]
  const missing = async () => {
    const { out } = await powershell(rules.map(([name]) => `if (-not (Get-NetFirewallRule -DisplayName ${ps(name)} -ErrorAction SilentlyContinue)) { 'MISSING' }`).join('\n'), { timeout: 60000 })
    return out.includes('MISSING')
  }
  if (!(await missing())) return 'ok'
  const script = rules
    .map(([name, args]) => `Get-NetFirewallRule -DisplayName ${ps(name)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule\nNew-NetFirewallRule -DisplayName ${ps(name)} -Direction Inbound ${args} -Action Allow -Profile Any -ErrorAction Stop | Out-Null`)
    .join('\n')
  await powershell(`try {\n${script}\n} catch { 'NEED_ADMIN' }`, { timeout: 60000 }) // works when the launcher already runs as administrator
  if (!(await missing())) return 'ok'
  if (!ask) return 'need_admin'
  if (!(await asAdmin(script))) return 'declined'
  return (await missing()) ? 'need_admin' : 'ok'
}

/* ---------------------------------------------------------------- networks and the hotspot */

/** Names of the connected networks by interface: Wi-Fi name (or the adapter's) and its kind. */
export async function networkNames() {
  const { out } = await powershell(
    "Get-NetIPConfiguration | ForEach-Object { [pscustomobject]@{ alias = $_.InterfaceAlias; desc = $_.InterfaceDescription; profile = $_.NetProfile.Name } } | ConvertTo-Json -Compress",
    { timeout: 30000 },
  )
  const names = new Map()
  let list = []
  try {
    list = JSON.parse(out.slice(out.search(/[[{]/)))
  } catch {
    return names
  }
  for (const n of Array.isArray(list) ? list : [list]) {
    const desc = String(n.desc || '')
    const kind = /Wi-?Fi Direct|Virtual Adapter/i.test(desc) || /^Local Area Connection\*/i.test(n.alias) ? 'hotspot'
      : /Wireless|Wi-?Fi|802\.11|WLAN/i.test(desc) ? 'wifi'
      : /Remote NDIS|iPhone|Apple Mobile|Android/i.test(desc) ? 'phone'
      : /Ethernet|GbE|PCIe|LAN|Gigabit/i.test(desc) ? 'ethernet' : 'other'
    names.set(n.alias, { name: kind === 'wifi' && n.profile ? n.profile : n.alias, kind })
  }
  return names
}

// Windows' Mobile hotspot, driven through its own programming interface (WinRT), as the
// Settings app does it. It shares a connection: without any, Windows refuses to start it.
const HOTSPOT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
$asTaskAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await($op, [Type]$type) { $t = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
function AwaitAction($op) { $t = $asTaskAction.Invoke($null, @($op)); $t.Wait(-1) | Out-Null }
[Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime] | Out-Null
[Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime] | Out-Null
$conn = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if (-not $conn) { $conn = [Windows.Networking.Connectivity.NetworkInformation]::GetConnectionProfiles() | Where-Object { $_.GetNetworkConnectivityLevel() -ne 'None' } | Select-Object -First 1 }
if (-not $conn) { @{ error = 'no_connection' } | ConvertTo-Json -Compress; exit }
try { $tm = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($conn) } catch { @{ error = 'unsupported'; message = $_.Exception.Message } | ConvertTo-Json -Compress; exit }
function Status($extra) {
  $cfg = $tm.GetCurrentAccessPointConfiguration()
  $s = @{ state = "$($tm.TetheringOperationalState)"; clients = $tm.ClientCount; ssid = $cfg.Ssid; shares = $conn.ProfileName }
  if ($extra) { $extra.GetEnumerator() | ForEach-Object { $s[$_.Key] = $_.Value } }
  $s | ConvertTo-Json -Compress
}
`

async function hotspotRun(action) {
  const { out } = await powershell(`${HOTSPOT}\n${action}`, { timeout: 90000 })
  try {
    return JSON.parse(out.slice(out.lastIndexOf('{')))
  } catch {
    return { error: 'failed', message: out.slice(-500) }
  }
}

/** { state: On | Off | InTransition, clients, ssid, shares } or { error }. */
export const hotspotStatus = () => hotspotRun('Status')

/** Turns the hotspot on with this name and password. */
export function hotspotOn({ ssid, password }) {
  return hotspotRun(`
$cfg = $tm.GetCurrentAccessPointConfiguration()
if ($cfg.Ssid -ne ${ps(ssid)} -or $cfg.Passphrase -ne ${ps(password)}) {
  if ("$($tm.TetheringOperationalState)" -eq 'On') { Await ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) | Out-Null }
  $cfg.Ssid = ${ps(ssid)}
  $cfg.Passphrase = ${ps(password)}
  AwaitAction ($tm.ConfigureAccessPointAsync($cfg))
}
if ("$($tm.TetheringOperationalState)" -eq 'On') { Status @{ result = 'Success' }; exit }
$r = Await ($tm.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
Status @{ result = "$($r.Status)"; message = $r.AdditionalErrorMessage }`)
}

export function hotspotOff() {
  return hotspotRun(`
if ("$($tm.TetheringOperationalState)" -ne 'Off') { $r = Await ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]); Status @{ result = "$($r.Status)" }; exit }
Status @{ result = 'Success' }`)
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
  const fromTemplate = fs
    .readFileSync(template, 'utf8')
    .replaceAll('__APP__', ctx.app.replace(/\\/g, '/'))
    .replaceAll('127.0.0.1:8000', `127.0.0.1:${ctx.settings.appPort}`)
  // Only this computer and the devices on the system's network (picked in the launcher)
  const access = apacheAccessRule(ctx.settings.appPort, ctx.access?.())
  const wantRepo = access.length ? `${fromTemplate.replace(/\s*$/, '')}\r\n\r\n${access.join('\r\n')}` : fromTemplate
  const oldRepo = fs.existsSync(repoConf) ? fs.readFileSync(repoConf, 'utf8') : null
  const original = fs.readFileSync(httpdConf, 'utf8')
  const lines = original.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (let i = 0; i < lines.length; i++) {
    for (const m of ['proxy_module', 'proxy_http_module', 'ssl_module', 'socache_shmcb_module', 'headers_module', 'authz_host_module']) {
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
  return null // the launcher keeps Windows awake (device.js)
}

/* ---------------------------------------------------------------- the device (device.js) */

export async function power() {
  const { out } = await powershell(
    'Add-Type -AssemblyName System.Windows.Forms; $p = [System.Windows.Forms.SystemInformation]::PowerStatus; @{ line = "$($p.PowerLineStatus)"; charge = "$($p.BatteryChargeStatus)"; percent = $p.BatteryLifePercent } | ConvertTo-Json -Compress',
    { timeout: 30000 },
  )
  try {
    return parseWinPower(JSON.parse(out.slice(out.indexOf('{'))))
  } catch {
    return null
  }
}

// Closing the lid: the power plan's "Lid close action", on the charger (AC) and on battery (DC)
const LID = ['SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION']

export const lidReady = async () => true
export const lidAllow = async () => true

/** { ac, dc }: what to put back; null on a computer without that setting. */
export async function lidGet() {
  const { code, out } = await run('powercfg', ['/query', ...LID], { timeout: 20000 })
  return code === 0 ? parsePowercfgLid(out) : null
}

/**
 * 'stay_on' (do nothing) or what lidGet() gave. Windows usually lets anyone change the power
 * plan; where it does not, it asks as administrator (`ask`: someone is there to answer).
 */
export async function lidSet(value, { ask = false } = {}) {
  const { ac, dc } = value === 'stay_on' ? { ac: 0, dc: 0 } : value || {}
  if (![ac, dc].every((v) => Number.isInteger(v) && v >= 0 && v <= 4)) return false
  const commands = [
    ['/setacvalueindex', ...LID, String(ac)],
    ['/setdcvalueindex', ...LID, String(dc)],
    ['/setactive', 'SCHEME_CURRENT'],
  ]
  let ok = true
  for (const args of commands) ok = (await run('powercfg', args, { timeout: 20000 })).code === 0 && ok
  if (ok || !ask) return ok
  if (!(await asAdmin(commands.map((args) => `powercfg ${args.join(' ')}`).join('\n')))) return false
  const now = await lidGet()
  return !!now && now.ac === ac && now.dc === dc
}

/** Whether Windows waits for a restart to finish installing updates (it may restart by itself). */
export async function updatesPending() {
  const { out } = await powershell(
    "(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')",
    { timeout: 20000 },
  )
  return out.trim() === 'True'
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
