// Answers phones that look for repo.local (multicast DNS, as Bonjour does), while the system
// runs. The computer keeps its own name: nothing to rename, and nothing left behind on stop.
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import packet from 'dns-packet'
import { addressesFor, connectedNetworks, sameSubnet } from './network.js'

const GROUP = '224.0.0.251'
const PORT = 5353
const TTL = 120 // seconds phones keep the answer
const LEGACY_TTL = 10

// dns-packet reads a question's "unicast response" bit as part of its class
const CLASSES = new Set(['IN', 'ANY', 'UNKNOWN_32769', 'UNKNOWN_33023'])
const wantsUnicast = (q) => String(q.class).startsWith('UNKNOWN_')

/**
 * The answer to an mDNS query for `name`, or null. `legacy`: a simple resolver that asked from
 * another port than 5353 and wants a plain DNS answer back.
 */
export function answerFor(message, { name, addresses, legacy = false }) {
  if (message.type !== 'query' || !addresses.length) return null
  const host = name.toLowerCase()
  const ours = (message.questions || []).filter((q) => q.name.toLowerCase() === host && CLASSES.has(q.class))
  if (!ours.length) return null
  const ttl = legacy ? LEGACY_TTL : TTL
  const flush = !legacy
  const a = addresses.map((ip) => ({ name, type: 'A', class: 'IN', ttl, flush, data: ip }))
  // "There is no IPv6 address": phones stop waiting for one
  const nsec = { name, type: 'NSEC', class: 'IN', ttl, flush, data: { nextDomain: name, rrtypes: ['A'] } }
  const wantsA = ours.some((q) => q.type === 'A' || q.type === 'ANY')
  const wantsAAAA = ours.some((q) => q.type === 'AAAA')
  if (!wantsA && !wantsAAAA) return null
  // The asker already has these addresses for long enough: no need to repeat them
  if (wantsA && !legacy) {
    const known = (message.answers || []).filter((r) => r.type === 'A' && r.name.toLowerCase() === host && r.ttl > TTL / 2).map((r) => r.data)
    if (addresses.every((ip) => known.includes(ip)) && !wantsAAAA) return null
  }
  return {
    type: 'response',
    id: legacy ? message.id : 0,
    flags: packet.AUTHORITATIVE_ANSWER,
    questions: legacy ? ours : [],
    answers: wantsA ? a : [nsec],
    additionals: wantsA ? [nsec] : a,
  }
}

/** Says "repo.local is here" on the computer's networks. */
export class NameAnnouncer extends EventEmitter {
  /** `chosen()`: the network chosen in the settings ('' = every network). */
  constructor({ name, chosen = () => '' }) {
    super()
    this.name = name
    this.chosen = chosen
    this.socket = null
    this.senders = new Map() // interface address -> a socket that multicasts on that network
    this.lastSent = new Map()
    this.running = false
    this.answered = 0
  }

  networks() {
    return connectedNetworks()
  }

  /** Resolves to true once it listens, false when it could not (another program holds the port). */
  start() {
    if (this.socket) return Promise.resolve(this.running)
    return new Promise((resolve) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      this.socket = socket
      let settled = false
      const done = (ok) => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      socket.on('error', (e) => {
        this.emit('problem', e)
        if (!this.running) {
          this.close()
          done(false)
        }
      })
      socket.on('message', (msg, rinfo) => this.onMessage(msg, rinfo))
      socket.bind(PORT, () => {
        try {
          socket.setMulticastTTL(255)
          socket.setMulticastLoopback(true)
        } catch {
          /* defaults are fine */
        }
        this.running = true
        this.refresh()
        this.announce()
        done(true)
      })
    })
  }

  /** Joins the networks connected since the last look (and drops the gone ones). */
  refresh() {
    if (!this.socket) return
    const nets = this.networks()
    const now = new Set(nets.map((n) => n.ip))
    for (const [ip, sender] of this.senders) {
      if (now.has(ip)) continue
      try {
        sender.close()
      } catch {
        /* closed */
      }
      this.senders.delete(ip)
    }
    for (const n of nets) {
      if (this.senders.has(n.ip)) continue
      try {
        this.socket.addMembership(GROUP, n.ip)
      } catch {
        /* joined already, or the network is going away */
      }
      const sender = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      sender.on('error', () => {})
      sender.on('message', () => {}) // the main socket answers
      sender.bind(PORT, () => {
        try {
          sender.setMulticastInterface(n.ip)
          sender.setMulticastTTL(255)
          sender.ready = true
        } catch {
          /* the network went away */
        }
      })
      this.senders.set(n.ip, sender)
    }
  }

  onMessage(msg, rinfo) {
    let message
    try {
      message = packet.decode(msg)
    } catch {
      return
    }
    if (message.type !== 'query') return
    const nets = this.networks()
    const addresses = addressesFor(rinfo.address, nets, this.chosen())
    const legacy = rinfo.port !== PORT
    const answer = answerFor(message, { name: this.name, addresses, legacy })
    if (!answer) return
    this.answered++
    const buf = packet.encode(answer)
    if (legacy || (message.questions || []).some(wantsUnicast)) {
      this.socket.send(buf, rinfo.port, rinfo.address)
      if (legacy) return
    }
    // Multicast on the asker's network, at most once a second
    const net = nets.find((n) => n.ip === rinfo.address) || nets.find((n) => sameSubnet(n.ip, rinfo.address, n.netmask))
    const sender = net && this.senders.get(net.ip)
    if (!sender?.ready) {
      // No way to reach that network by multicast: straight back to the asker (allowed on the same network)
      this.socket.send(buf, rinfo.port, rinfo.address)
      return
    }
    if (Date.now() - (this.lastSent.get(net.ip) || 0) < 1000) return
    this.lastSent.set(net.ip, Date.now())
    sender.send(buf, PORT, GROUP)
  }

  /** Tells every network at once (on start and when a network changes), twice as the rules ask. */
  announce(ttl = TTL) {
    if (!this.socket) return
    const chosen = this.chosen()
    for (const n of this.networks()) {
      if (chosen && n.id !== chosen) continue
      const sender = this.senders.get(n.ip)
      if (!sender) continue
      const buf = packet.encode({
        type: 'response',
        id: 0,
        flags: packet.AUTHORITATIVE_ANSWER,
        answers: [{ name: this.name, type: 'A', class: 'IN', ttl, flush: true, data: n.ip }],
      })
      const send = () => {
        if (!sender.ready) return // its network was not ready (or went away)
        try {
          sender.send(buf, PORT, GROUP)
        } catch {
          /* closed meanwhile */
        }
      }
      setTimeout(send, 300)
      if (ttl) setTimeout(send, 1300)
    }
  }

  /** Stops answering; phones forget the name ("goodbye": time to live 0). */
  async stop() {
    if (!this.socket) return
    this.announce(0)
    await new Promise((r) => setTimeout(r, 600))
    this.close()
  }

  close() {
    for (const sender of this.senders.values()) {
      try {
        sender.close()
      } catch {
        /* closed */
      }
    }
    this.senders.clear()
    try {
      this.socket?.close()
    } catch {
      /* closed */
    }
    this.socket = null
    this.running = false
  }
}
