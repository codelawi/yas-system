import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { Device, clockAlert, diskAlert, parsePmsetBatt, parsePowercfgLid, parseSleepDisabled, parseWinPower, powerAlert } from '../device.js'
import { cleanPatch } from '../settings.js'

const GB = 1024 ** 3

test('disk: a warning under 5 GB free, an error under 1 GB', () => {
  assert.equal(diskAlert({ free: 70 * GB, total: 250 * GB }), null)
  assert.deepEqual(diskAlert({ free: 3 * GB, total: 250 * GB }), { id: 'disk_low', k: 'disk_low', level: 'warn', p: { gb: '3.0' } })
  assert.equal(diskAlert({ free: 0.5 * GB, total: 250 * GB }).level, 'error')
  assert.equal(diskAlert({ free: undefined, total: 0 }), null)
})

test('power: on battery is a warning, a low battery an error (the same alert)', () => {
  assert.equal(powerAlert({ onBattery: false, percent: 10 }), null)
  assert.deepEqual(powerAlert({ onBattery: true, percent: 80 }), { id: 'battery', k: 'on_battery', level: 'warn', p: { percent: 80 } })
  assert.deepEqual(powerAlert({ onBattery: true, percent: 30 }), { id: 'battery', k: 'battery_low', level: 'error', p: { percent: 30 } })
  assert.equal(powerAlert({ onBattery: true, percent: null }).p.percent, '?')
})

test('clock: more than two minutes off', () => {
  assert.equal(clockAlert(null), null)
  assert.equal(clockAlert(90000), null)
  assert.deepEqual(clockAlert(5 * 60000), { id: 'clock', k: 'clock_ahead', level: 'warn', p: { minutes: 5 } })
  assert.equal(clockAlert(-3 * 60000).k, 'clock_behind')
})

test('macOS: pmset output', () => {
  const laptop = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=6226019)\t100%; charged; 0:00 remaining present: true\n"
  assert.deepEqual(parsePmsetBatt(laptop), { onBattery: false, hasBattery: true, percent: 100, charging: true })
  const unplugged = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=6226019)\t42%; discharging; 3:10 remaining present: true\n"
  assert.deepEqual(parsePmsetBatt(unplugged), { onBattery: true, hasBattery: true, percent: 42, charging: false })
  assert.deepEqual(parsePmsetBatt("Now drawing from 'AC Power'\n"), { onBattery: false, hasBattery: false, percent: null, charging: null })
  assert.equal(parseSleepDisabled('System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n sleep 1\n'), 1)
  assert.equal(parseSleepDisabled('System-wide power settings:\nCurrently in use:\n sleep 1\n'), 0)
})

test('Windows: the lid action and the power status, in any language', () => {
  const english = [
    'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)',
    '  Subgroup GUID: 4f971e89-eebd-4455-a8de-9e59040e7347  (Power buttons and lid)',
    '    Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)',
    '      Possible Setting Index: 000',
    '      Possible Setting Friendly Name: Do nothing',
    '      Possible Setting Index: 001',
    '      Possible Setting Friendly Name: Sleep',
    '    Current AC Power Setting Index: 0x00000001',
    '    Current DC Power Setting Index: 0x00000002',
  ].join('\r\n')
  assert.deepEqual(parsePowercfgLid(english), { ac: 1, dc: 2 })
  const arabic = 'مؤشر إعداد طاقة التيار المتردد الحالي: 0x00000000\r\nمؤشر إعداد طاقة التيار المباشر الحالي: 0x00000001'
  assert.deepEqual(parsePowercfgLid(arabic), { ac: 0, dc: 1 })
  assert.equal(parsePowercfgLid('Invalid Parameters'), null)
  assert.deepEqual(parseWinPower({ line: 'Offline', charge: 'Low', percent: 0.25 }), { onBattery: true, hasBattery: true, percent: 25, charging: false })
  assert.deepEqual(parseWinPower({ line: 'Online', charge: 'NoSystemBattery', percent: 255 }), { onBattery: false, hasBattery: false, percent: null, charging: null })
  assert.equal(parseWinPower({ line: 'Online', charge: 'High, Charging', percent: 0.9 }).charging, true)
})

test('the saved lid setting is not changed from the settings screen', () => {
  assert.deepEqual(cleanPatch({ lidSaved: { ac: 0, dc: 0 }, lidNoSleep: false, keepScreenOn: 1 }), { lidNoSleep: false, keepScreenOn: true })
})

/** A device with a pretend computer: what it was asked to do is in `calls`. */
function fakeDevice({ ready = true, allow = true, lid = { ac: 1, dc: 1 }, power = { onBattery: false, hasBattery: true, percent: 90 }, settings = {} } = {}) {
  const calls = []
  const store = { preventSleep: true, keepScreenOn: true, lidNoSleep: true, lidSaved: null, lang: 'ar', ...settings }
  const log = []
  const platform = {
    lidReady: async () => ready,
    lidAllow: async () => {
      calls.push('allow')
      if (allow) ready = true
      return allow
    },
    lidGet: async () => lid,
    lidSet: async (value) => {
      calls.push(['lidSet', value])
      if (value !== 'stay_on') lid = value
      return true
    },
    power: async () => power,
    updatesPending: async () => false,
  }
  let blockers = 0
  const keepAwake = {
    start: (type) => {
      calls.push(['awake', type])
      return ++blockers
    },
    stop: (id) => calls.push(['asleep', id]),
  }
  const device = new Device({
    platform,
    keepAwake,
    settings: () => store,
    save: (patch) => Object.assign(store, patch),
    logs: { launcher: (level, k) => log.push(`${level} ${k}`) },
    diskPath: os.tmpdir(),
    clock: async () => 7 * 60000,
  })
  return { device, calls, store, log, setPower: (p) => (power = p) }
}

test('device: keeps the computer awake, saves the lid setting once, and puts all back', async () => {
  const { device, calls, store } = fakeDevice()
  const r = await device.apply({ interactive: false })
  assert.deepEqual(r, { sleep: 'on', screen: true, lid: 'on' })
  assert.deepEqual(store.lidSaved, { ac: 1, dc: 1 })
  assert.deepEqual(calls.slice(0, 2), [['awake', 'prevent-display-sleep'], ['lidSet', 'stay_on']])
  // Applied again (a setting saved): what was there before the first time is kept
  await device.apply({ interactive: true })
  assert.deepEqual(store.lidSaved, { ac: 1, dc: 1 })
  await device.restore()
  assert.equal(store.lidSaved, null)
  assert.deepEqual(calls.at(-1), ['lidSet', { ac: 1, dc: 1 }])
  assert.equal(device.state.active, false)
  assert.equal(device.blocker, null)
})

test('device: at boot nobody is asked for the password; the Allow button asks', async () => {
  const { device, calls, store } = fakeDevice({ ready: false })
  assert.equal((await device.apply({ interactive: false })).lid, 'need_permission')
  assert.ok(!calls.includes('allow'))
  assert.equal(store.lidSaved, null)
  assert.equal(await device.allowLid(), 'on')
  assert.ok(calls.includes('allow'))
  assert.deepEqual(store.lidSaved, { ac: 1, dc: 1 })
  await device.restore()
})

test('device: a password turned down leaves the lid as it was', async () => {
  const { device, store } = fakeDevice({ ready: false, allow: false })
  assert.equal((await device.apply({ interactive: true })).lid, 'declined')
  assert.equal(store.lidSaved, null)
  await device.restore()
})

test('device: settings turned off, nothing is changed; the lid is put back when its setting is turned off', async () => {
  const off = fakeDevice({ settings: { preventSleep: false, keepScreenOn: false, lidNoSleep: false } })
  assert.deepEqual(await off.device.apply({ interactive: true }), { sleep: 'off', screen: false, lid: 'off' })
  assert.equal(off.calls.length, 0)
  await off.device.restore()

  const { device, store, calls } = fakeDevice({ settings: { keepScreenOn: false } })
  assert.deepEqual(await device.apply({ interactive: true }), { sleep: 'on', screen: false, lid: 'on' })
  assert.deepEqual(calls[0], ['awake', 'prevent-app-suspension'])
  store.lidNoSleep = false
  assert.equal((await device.apply({ interactive: true })).lid, 'off')
  assert.equal(store.lidSaved, null)
  await device.restore()
})

test('device: alerts go to the log once when they come and once when they are over', async () => {
  const { device, log, setPower } = fakeDevice({ power: { onBattery: true, hasBattery: true, percent: 50 } })
  await device.apply({ interactive: true })
  const alerts = await device.check({ clock: true })
  assert.deepEqual(alerts.map((a) => a.k).sort(), ['clock_ahead', 'on_battery'])
  await device.check()
  assert.equal(log.filter((l) => l === 'warn dev_on_battery').length, 1)
  setPower({ onBattery: true, hasBattery: true, percent: 20 })
  await device.check()
  assert.ok(log.includes('error dev_battery_low'))
  assert.ok(!log.includes('ok dev_battery_gone')) // still on battery: not "back on the charger"
  setPower({ onBattery: false, hasBattery: true, percent: 21 })
  await device.check()
  assert.equal(log.filter((l) => l === 'ok dev_battery_gone').length, 1)
  assert.equal(device.state.clock.offset, 7 * 60000)
  await device.restore()
  // A check that ends after the stop changes nothing
  assert.deepEqual(await device.check(), [])
  assert.equal(device.state.power, null)
})
