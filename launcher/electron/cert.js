// The https certificate, as the start scripts make it: our own certificate authority (phones
// install it once) and a certificate for repo.local and this computer's names and addresses.
// The same files as the scripts (backend/storage/https), so either can start the system.
import { X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { run } from './proc.js'

const CA_CONF = [
  '[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no',
  '[dn]', 'CN = Equipment Repository CA', 'O = Equipment Repository',
  '[ext]', 'basicConstraints = critical, CA:TRUE, pathlen:0', 'keyUsage = critical, keyCertSign, cRLSign', 'subjectKeyIdentifier = hash',
]

export const certFiles = (httpsDir) => ({
  caKey: path.join(httpsDir, 'repo-ca.key'),
  caCrt: path.join(httpsDir, 'repo-ca.crt'),
  key: path.join(httpsDir, 'repo.key'),
  crt: path.join(httpsDir, 'repo.crt'),
})

/** The names and addresses the certificate must cover: repo.local first (the address on the labels). */
export function certNames({ name, pcName, ips }) {
  const names = [`DNS:${name}.local`, `DNS:${name}`, 'DNS:localhost']
  if (pcName) names.push(`DNS:${pcName}`, `DNS:${pcName}.local`)
  names.push('IP:127.0.0.1', 'IP:192.168.137.1') // 192.168.137.1: this computer on its own Windows hotspot
  for (const ip of ips || []) names.push(`IP:${ip}`)
  return [...new Set(names)]
}

/**
 * What a certificate covers, as "DNS:x" / "IP:y" items. Node writes "IP Address:1.2.3.4".
 */
export function coveredNames(cert) {
  return (cert.subjectAltName || '')
    .split(/,\s*/)
    .map((s) => s.replace(/^IP Address:/, 'IP:'))
    .filter(Boolean)
}

/**
 * Whether the certificate must be made again: missing, not from our authority, ending within
 * 30 days, or missing a name or today's address (not every other address: some virtual network
 * cards get a new one at each restart).
 */
export function certProblem({ crt, key, caCrt }, names, mainIp, now = Date.now()) {
  if (!fs.existsSync(crt) || !fs.existsSync(key)) return 'missing'
  let cert, ca
  try {
    cert = new X509Certificate(fs.readFileSync(crt))
    ca = new X509Certificate(fs.readFileSync(caCrt))
  } catch {
    return 'unreadable'
  }
  if (!cert.verify(ca.publicKey)) return 'other_ca'
  if (Date.parse(cert.validTo) < now + 30 * 86400000) return 'ending'
  const have = new Set(coveredNames(cert).map((n) => n.toLowerCase()))
  const must = names.filter((n) => n.startsWith('DNS:')).concat('IP:127.0.0.1', mainIp ? [`IP:${mainIp}`] : [])
  const missing = must.filter((n) => !have.has(n.toLowerCase()))
  return missing.length ? `missing ${missing.join(', ')}` : null
}

/**
 * Makes the authority (once) and the certificate when needed. `openssl` is the program to use.
 * Returns { newCa, newCert, problem } or throws with openssl's message.
 */
export async function ensureCertificate({ httpsDir, openssl, names, mainIp, name }) {
  fs.mkdirSync(httpsDir, { recursive: true })
  const f = certFiles(httpsDir)
  // XAMPP's openssl.cnf path is often wrong; our own config is passed each time
  const env = { OPENSSL_CONF: '' }
  const ssl = async (...args) => {
    const { code, out } = await run(openssl, args, { env, timeout: 60000 })
    if (code !== 0) throw new Error(`openssl ${args[0]} failed:\n${out}`)
  }
  let newCa = false
  if (!fs.existsSync(f.caKey) || !fs.existsSync(f.caCrt)) {
    const conf = path.join(httpsDir, 'ca.cnf')
    fs.writeFileSync(conf, CA_CONF.join('\n') + '\n')
    try {
      await ssl('req', '-x509', '-new', '-nodes', '-newkey', 'rsa:2048', '-sha256', '-days', '3650', '-keyout', f.caKey, '-out', f.caCrt, '-config', conf)
    } finally {
      fs.rmSync(conf, { force: true })
    }
    try {
      fs.chmodSync(f.caKey, 0o600)
    } catch {
      /* Windows */
    }
    newCa = true
  }
  const problem = newCa ? 'new_ca' : certProblem(f, names, mainIp)
  if (problem) {
    const conf = path.join(httpsDir, 'repo.cnf')
    const csr = path.join(httpsDir, 'repo.csr')
    fs.writeFileSync(
      conf,
      [
        '[req]', 'distinguished_name = dn', 'prompt = no', '[dn]', `CN = ${name}.local`,
        '[ext]', 'basicConstraints = critical, CA:FALSE', 'keyUsage = critical, digitalSignature, keyEncipherment', 'extendedKeyUsage = serverAuth',
        `subjectAltName = ${names.join(', ')}`, 'subjectKeyIdentifier = hash', 'authorityKeyIdentifier = keyid, issuer',
      ].join('\n') + '\n',
    )
    try {
      await ssl('req', '-new', '-nodes', '-newkey', 'rsa:2048', '-keyout', f.key, '-out', csr, '-config', conf)
      // iPhones refuse https certificates valid for more than 825 days
      await ssl('x509', '-req', '-in', csr, '-CA', f.caCrt, '-CAkey', f.caKey, '-CAcreateserial', '-out', f.crt, '-days', '825', '-sha256', '-extfile', conf, '-extensions', 'ext')
    } finally {
      fs.rmSync(conf, { force: true })
      fs.rmSync(csr, { force: true })
    }
    try {
      fs.chmodSync(f.key, 0o600)
    } catch {
      /* Windows */
    }
  }
  return { newCa, newCert: !!problem, problem, files: f }
}

/** The authority's SHA-1 thumbprint, as Windows names it in its certificate stores. */
export function caThumbprint(caCrt) {
  try {
    return new X509Certificate(fs.readFileSync(caCrt)).fingerprint.replace(/:/g, '').toUpperCase()
  } catch {
    return ''
  }
}
