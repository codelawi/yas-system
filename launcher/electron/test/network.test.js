import { test } from 'node:test'
import assert from 'node:assert/strict'
import packet from 'dns-packet'
import { HOTSPOT_ID, addressesFor, apacheAccessRule, choiceOf, connectedNetworks, findChosen, mainNetwork, networksKey, sameSubnet, subnetOf } from '../network.js'
import { answerFor } from '../mdns.js'
import { cleanPatch, newHotspotPassword } from '../settings.js'

const INTERFACES = {
  lo0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
  en0: [
    { family: 'IPv6', address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', internal: false },
    { family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false, mac: 'aa' },
  ],
  en4: [{ family: 'IPv4', address: '172.20.10.3', netmask: '255.255.255.240', internal: false, mac: 'bb' }],
  en5: [{ family: 'IPv4', address: '169.254.3.4', netmask: '255.255.0.0', internal: false }],
}
const nets = connectedNetworks(INTERFACES)

test('connected networks: IPv4 only, no loopback, no self-assigned address', () => {
  assert.deepEqual(nets.map((n) => n.id), ['en0', 'en4'])
  assert.equal(networksKey(nets), 'en0=192.168.1.20,en4=172.20.10.3')
})

test('subnets', () => {
  assert.ok(sameSubnet('172.20.10.3', '172.20.10.14', '255.255.255.240'))
  assert.ok(!sameSubnet('172.20.10.3', '172.20.10.17', '255.255.255.240'))
  assert.ok(sameSubnet('192.168.137.1', '192.168.137.200', '255.255.255.0'))
})

test('main network: the chosen one, else the computer hotspot, else a phone hotspot, else the first', () => {
  assert.equal(mainNetwork(nets, 'en0').id, 'en0')
  assert.equal(mainNetwork(nets, '').id, 'en4') // the iPhone hotspot
  assert.equal(mainNetwork(nets, 'gone').id, 'en4')
  const withHotspot = [...nets, { id: 'Local Area Connection* 10', ip: '192.168.137.1', netmask: '255.255.255.0' }]
  assert.equal(mainNetwork(withHotspot, '').ip, '192.168.137.1')
  assert.equal(mainNetwork([], ''), null)
})

test('the chosen network: by its interface, the Windows hotspot by its address', () => {
  assert.equal(findChosen(nets, 'en0').ip, '192.168.1.20')
  assert.equal(findChosen(nets, 'gone'), null)
  assert.equal(findChosen(nets, ''), null)
  const hotspot = { id: 'Local Area Connection* 12', ip: '192.168.137.1', netmask: '255.255.255.0' }
  assert.equal(findChosen(nets, HOTSPOT_ID), null) // not open yet
  assert.equal(findChosen([...nets, hotspot], HOTSPOT_ID), hotspot)
  assert.equal(choiceOf(hotspot, true), HOTSPOT_ID)
  assert.equal(choiceOf(hotspot, false), 'Local Area Connection* 12')
  assert.equal(choiceOf(nets[0], true), 'en0')
  assert.equal(choiceOf(null, true), '')
})

test("subnets for Apache, and its rule: this computer and the chosen network's devices only", () => {
  assert.equal(subnetOf(nets[0]), '192.168.1.0/24')
  assert.equal(subnetOf(nets[1]), '172.20.10.0/28')
  assert.equal(subnetOf({ ip: '10.20.30.40', netmask: '255.255.0.0' }), '10.20.0.0/16')
  assert.equal(subnetOf({ ip: '10.1.2.3', netmask: '255.255.255.255' }), '10.1.2.3/32')
  assert.equal(subnetOf(null), null)
  assert.deepEqual(apacheAccessRule(8000, null), [])
  const rule = apacheAccessRule(8001, '192.168.1.0/24').join('\n')
  assert.match(rule, /<Proxy "http:\/\/127\.0\.0\.1:8001\/\*">/)
  assert.match(rule, /Require local/)
  assert.match(rule, /Require ip 192\.168\.1\.0\/24/)
})

test('a phone gets this computer address on its own network', () => {
  assert.deepEqual(addressesFor('172.20.10.14', nets, ''), ['172.20.10.3'])
  assert.deepEqual(addressesFor('192.168.1.77', nets, ''), ['192.168.1.20'])
  assert.deepEqual(addressesFor('10.0.0.5', nets, ''), []) // not on our networks
  // a network chosen: phones elsewhere get nothing
  assert.deepEqual(addressesFor('192.168.1.77', nets, 'en4'), [])
  assert.deepEqual(addressesFor('172.20.10.14', nets, 'en4'), ['172.20.10.3'])
  // this computer asking itself: the main address
  assert.deepEqual(addressesFor('192.168.1.20', nets, ''), ['172.20.10.3'])
})

const query = (questions, extra = {}) => ({ type: 'query', id: 7, flags: 0, questions, answers: [], ...extra })

test('mDNS: answers an A question for repo.local', () => {
  const r = answerFor(query([{ name: 'Repo.Local', type: 'A', class: 'IN' }]), { name: 'repo.local', addresses: ['172.20.10.3'] })
  assert.equal(r.type, 'response')
  assert.equal(r.id, 0)
  assert.deepEqual(r.questions, [])
  assert.equal(r.answers[0].data, '172.20.10.3')
  assert.equal(r.answers[0].flush, true)
  assert.equal(r.additionals[0].type, 'NSEC')
  // the same through the wire format
  const back = packet.decode(packet.encode(r))
  assert.equal(back.answers[0].data, '172.20.10.3')
  assert.equal(back.answers[0].ttl, 120)
})

test('mDNS: plain resolvers (another port) get a plain answer with their question', () => {
  const r = answerFor(query([{ name: 'repo.local', type: 'A', class: 'IN' }]), { name: 'repo.local', addresses: ['10.1.1.1'], legacy: true })
  assert.equal(r.id, 7)
  assert.equal(r.questions.length, 1)
  assert.equal(r.answers[0].ttl, 10)
  assert.equal(r.answers[0].flush, false)
})

test('mDNS: no answer for other names, responses, nothing to give, or what the asker knows', () => {
  const opts = { name: 'repo.local', addresses: ['10.1.1.1'] }
  assert.equal(answerFor(query([{ name: 'other.local', type: 'A', class: 'IN' }]), opts), null)
  assert.equal(answerFor({ ...query([{ name: 'repo.local', type: 'A', class: 'IN' }]), type: 'response' }, opts), null)
  assert.equal(answerFor(query([{ name: 'repo.local', type: 'A', class: 'IN' }]), { ...opts, addresses: [] }), null)
  assert.equal(answerFor(query([{ name: 'repo.local', type: 'TXT', class: 'IN' }]), opts), null)
  const known = query([{ name: 'repo.local', type: 'A', class: 'IN' }], { answers: [{ name: 'repo.local', type: 'A', class: 'IN', ttl: 110, data: '10.1.1.1' }] })
  assert.equal(answerFor(known, opts), null)
})

test('mDNS: an IPv6 question gets "A only"; the unicast bit is understood', () => {
  const r = answerFor(query([{ name: 'repo.local', type: 'AAAA', class: 'UNKNOWN_32769' }]), { name: 'repo.local', addresses: ['10.1.1.1'] })
  assert.equal(r.answers[0].type, 'NSEC')
  assert.deepEqual(r.answers[0].data.rrtypes, ['A'])
  assert.equal(r.additionals[0].data, '10.1.1.1')
})

test('the network is not taken from the settings screen (it is picked next to Start)', () => {
  assert.deepEqual(cleanPatch({ network: 'en0', networkName: 'x', appPort: 8001 }), { appPort: 8001 })
})

test('hotspot settings follow the Wi-Fi rules', () => {
  assert.deepEqual(cleanPatch({ hotspotSsid: '', hotspotPassword: 'short' }), {})
  assert.deepEqual(cleanPatch({ hotspotSsid: 'repo', hotspotPassword: 'abcd2345' }), { hotspotSsid: 'repo', hotspotPassword: 'abcd2345' })
  assert.deepEqual(cleanPatch({ hotspotPassword: 'كلمة سر طويلة' }), {})
  assert.deepEqual(cleanPatch({ hotspotSsid: 'x'.repeat(33) }), {})
  const p = newHotspotPassword()
  assert.equal(p.length, 10)
  assert.match(p, /^[a-z2-9]+$/)
})
