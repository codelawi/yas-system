// The networks this computer is connected to, and which of them the system uses.
import os from 'node:os'

export const HOTSPOT_IP = '192.168.137.1' // this computer on its own Windows hotspot
export const HOTSPOT_ID = 'hotspot' // the setting for that hotspot: chosen even while it is off
const PHONE_HOTSPOT = /^172\.20\.10\./ // an iPhone's hotspot

/** IPv4 address as a number. */
export const ipNumber = (ip) => String(ip).split('.').reduce((n, part) => n * 256 + (Number(part) & 255), 0)

export function sameSubnet(a, b, netmask) {
  const mask = ipNumber(netmask)
  return (ipNumber(a) & mask) >>> 0 === (ipNumber(b) & mask) >>> 0
}

/**
 * The connected networks from the system's interface list: [{ id, ip, netmask, mac }]
 * (`id` is the interface: en0, "Wi-Fi", "Ethernet"...). Self-assigned 169.254 addresses mean
 * "no network yet" and are left out.
 */
export function connectedNetworks(interfaces = os.networkInterfaces()) {
  const list = []
  for (const [id, addrs] of Object.entries(interfaces)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue
      if (a.internal || a.address.startsWith('169.254.')) continue
      list.push({ id, ip: a.address, netmask: a.netmask, mac: a.mac })
    }
  }
  return list
}

/**
 * The system's main network: the one chosen in the settings while it is connected; otherwise
 * this computer's own hotspot, then a phone's hotspot, then the first one.
 */
export function mainNetwork(networks, chosen) {
  if (chosen) {
    const found = networks.find((n) => n.id === chosen)
    if (found) return found
  }
  return networks.find((n) => n.ip === HOTSPOT_IP) || networks.find((n) => PHONE_HOTSPOT.test(n.ip)) || networks[0] || null
}

/**
 * The network chosen in the settings, while it is connected (null otherwise). The Windows
 * hotspot is known by its address: its interface gets a new name each time it opens.
 */
export function findChosen(networks, chosen) {
  if (!chosen) return null
  return networks.find((n) => (chosen === HOTSPOT_ID ? n.ip === HOTSPOT_IP : n.id === chosen)) || null
}

/** The value a network has in the list next to Start (the hotspot by its own id, on Windows). */
export const choiceOf = (network, isWin) => (network && isWin && network.ip === HOTSPOT_IP ? HOTSPOT_ID : network?.id || '')

/** A network's subnet as Apache's "Require ip" wants it: 192.168.1.20 / 255.255.255.0 -> 192.168.1.0/24. */
export function subnetOf(network) {
  if (!network?.ip || !network.netmask) return null
  const mask = ipNumber(network.netmask)
  const bits = mask.toString(2).replace(/0+$/, '').length
  const base = (ipNumber(network.ip) & mask) >>> 0
  return `${[24, 16, 8, 0].map((shift) => (base >>> shift) & 255).join('.')}/${bits}`
}

/**
 * The addresses to give a phone that asks for repo.local: this computer's address on the
 * phone's network. Asked by this computer itself: its main address. With a network chosen in
 * the settings, phones on other networks get no answer.
 */
export function addressesFor(sender, networks, chosen) {
  const allowed = chosen ? networks.filter((n) => n.id === chosen) : networks
  const own = networks.some((n) => n.ip === sender) || sender === '127.0.0.1'
  if (own) {
    const main = mainNetwork(networks, chosen)
    return main ? [main.ip] : []
  }
  return allowed.filter((n) => sameSubnet(n.ip, sender, n.netmask)).map((n) => n.ip)
}

/**
 * Apache's lines that let in only this computer and the devices on the system's network (the
 * subnet of the network picked in the launcher); others get "403 Forbidden". Only what Apache
 * forwards to the system is covered (XAMPP's phpMyAdmin keeps its own rule). None without a subnet.
 */
export function apacheAccessRule(appPort, subnet) {
  if (!subnet) return []
  return [
    "# Only this computer and the devices on the system's network (picked in the launcher)",
    `<Proxy "http://127.0.0.1:${appPort}/*">`,
    '    <RequireAny>',
    '        Require local',
    `        Require ip ${subnet}`,
    '    </RequireAny>',
    '</Proxy>',
    '',
  ]
}

/** A short fingerprint of the connected networks, to notice a change. */
export const networksKey = (networks) =>
  networks
    .map((n) => `${n.id}=${n.ip}`)
    .sort()
    .join(',')
