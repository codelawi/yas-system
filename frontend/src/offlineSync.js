/*
 * Sending the changes made on this phone without a connection (kept by sw.js) to the server.
 *
 * The changes go in the order they were made, each to the same API the pages use, with:
 * X-Offline-Change (a key of its own: a sync cut off half way can start again, a change already
 * saved gets its first answer), X-Offline-User (who made it) and X-Offline-At (when). See
 * App\Http\Middleware\ApplyOfflineChange.
 *
 * The server may have changed since the phone saved its copy. Before each change the phone knows
 * the server's data (a fresh copy, with what this sync sent applied to it as the server applies
 * it, offlineEdit.js), so an edit only sends what the phone changed: what changed on the server
 * stays. When both changed the same field to different values, or an item is gone on one side,
 * or what the phone added already exists on the server, the person decides at the end: the
 * rest goes on meanwhile, and what depends on an open question waits for the answer.
 */
import { documentRows } from './offlineData'
import { applyChange, boxState, equipmentLabel, equipmentState, groupState, isTempId, openCustodies, scanDocumentState, scanFolderState, scanRowFrom, scanRowState, toModel, voucherState } from './offlineEdit'
import { readSavedChanges, readSavedCopy, readSavedFile } from './offline'

/** The sync stopped (no connection, or the server refused): what was sent stays sent, the rest can be sent again. */
export class SyncStopped extends Error {
  constructor(reason, detail = '') {
    super(reason)
    this.reason = reason
    this.detail = detail
  }
}

/** Requests the service worker lets through to the server (sw.js). */
const DIRECT = { Accept: 'application/json', 'X-Repo-Direct': '1' }

async function call(method, path, { token, body, headers = {} } = {}) {
  const all = { ...DIRECT, ...headers }
  if (token) all.Authorization = `Bearer ${token}`
  let payload
  if (body instanceof FormData) payload = body
  else if (body !== undefined && method !== 'GET') {
    payload = JSON.stringify(body)
    all['Content-Type'] = 'application/json'
  }
  let response
  try {
    response = await fetch(path, { method, headers: all, body: payload, cache: 'no-store' })
  } catch {
    throw new SyncStopped('sync_unreachable')
  }
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  if (response.status === 401) throw new SyncStopped('offline_pin_again')
  if (response.status === 429) throw new SyncStopped('too_many_attempts')
  if (response.status >= 500) throw new SyncStopped('sync_server_error', `HTTP ${response.status}`)
  return { status: response.status, json, replayed: response.headers.get('X-Offline-Replayed') === '1' }
}

const errorOf = (res) => (res.json?.errors ? Object.values(res.json.errors)[0]?.[0] : res.json?.message) || `HTTP ${res.status}`
const ok = (res) => res.status >= 200 && res.status < 300

/** Whether the server answers (the phone itself checks, not its copy). */
export async function serverReachable() {
  try {
    return (await fetch('/api/network/ping', { headers: DIRECT, cache: 'no-store', signal: AbortSignal.timeout(5000) })).ok
  } catch {
    return false
  }
}

/** Unlocks on the server with the PIN of whoever syncs: { token, user }. */
export async function signInToSync(pin) {
  const res = await call('POST', '/api/auth/login', { body: { pin } })
  if (res.status !== 200) throw new SyncStopped(errorOf(res))
  return res.json
}

/* ---------- What each change did on the phone */

const keyOf = (type, id) => `${type}:${id}`
/** A photo is told apart by the v= of its address (a new photo gets a new one). */
const photoToken = (url) => (url ? new URL(url, 'https://repo.local').searchParams.get('v') || url : null)

function stateOf(m, type, id) {
  if (type === 'equipment') {
    const e = m.equipment.get(id)
    return e ? { ...equipmentState(e), photo: photoToken(e.photo_url), parent_id: e.parent_id } : null
  }
  if (type === 'box') {
    const b = m.boxes.get(id)
    return b ? { ...boxState(b), items: [...(m.boxItems.get(id) || [])] } : null
  }
  if (type === 'group') {
    const g = m.groups.get(id)
    return g ? groupState(g) : null
  }
  if (type === 'scan_folder') {
    const f = m.scanFolders.get(id)
    return f ? scanFolderState(f) : null
  }
  if (type === 'scan_document') {
    const d = m.scanDocuments.get(id)
    return d ? scanDocumentState(d) : null
  }
  if (type === 'scan_row') {
    const r = m.scanRows.get(id)
    return r ? scanRowState(r) : null
  }
  if (type === 'voucher') {
    const v = m.vouchers?.get(id)
    return v ? voucherState(m, v) : null
  }
  return null
}

/** What tells that someone changed it on the server: a scan document's revision goes up with every change in it. */
function stampOf(m, type, id) {
  if (type === 'scan_folder') {
    const f = m.scanFolders.get(id)
    const documents = [...m.scanDocuments.values()].filter((d) => d.scan_folder_id === id).map((d) => [d.id, d.revision])
    return f ? JSON.stringify([f.name, f.revision, documents.sort((a, b) => a[0] - b[0])]) : null
  }
  if (type === 'scan_document') return m.scanDocuments.has(id) ? String(m.scanDocuments.get(id).revision) : null
  // A voucher's revision goes up with every change to it (units added, issued, taken back)
  if (type === 'voucher') return m.vouchers?.has(id) ? String(m.vouchers.get(id).revision) : null
  if (type === 'scan_row') {
    const r = m.scanRows.get(id)
    return r ? JSON.stringify([r.code, r.cells, r.updated_at]) : null
  }
  const state = stateOf(m, type, id)
  return state && JSON.stringify(state)
}

/** The changes applied again to the copy they were made on, each with what it touched before and after. */
function replay(saved, changes) {
  const m = toModel(saved)
  for (const change of changes) for (const id of change.ids || []) m.nextId = Math.max(m.nextId, id + 1)
  const current = new Map()
  for (const id of m.equipment.keys()) current.set(keyOf('equipment', id), stateOf(m, 'equipment', id))
  for (const id of m.boxes.keys()) current.set(keyOf('box', id), stateOf(m, 'box', id))
  for (const id of m.groups.keys()) current.set(keyOf('group', id), stateOf(m, 'group', id))
  for (const type of ['scan_folder', 'scan_document', 'scan_row']) {
    for (const id of m[SCAN_MAPS[type]].keys()) current.set(keyOf(type, id), stateOf(m, type, id))
  }
  for (const id of m.vouchers?.keys() || []) current.set(keyOf('voucher', id), stateOf(m, 'voucher', id))
  const records = changes.map((change) => {
    const result = applyChange(m, change, { replay: true })
    const before = new Map()
    const after = new Map()
    for (const [type, id] of result.touched || []) {
      const key = keyOf(type, id)
      if (before.has(key)) continue
      before.set(key, current.has(key) ? current.get(key) : null)
      after.set(key, stateOf(m, type, id))
      current.set(key, after.get(key))
    }
    return { change, result, before, after }
  })
  return { records, final: m, last: current }
}

/* ---------- Merging an edit with the server's data */

const ABSENT = Symbol('absent')
const sameValue = (a, b) => (a === ABSENT) === (b === ABSENT) && String(a === ABSENT ? '' : (a ?? '')) === String(b === ABSENT ? '' : (b ?? ''))
const fieldValue = (state, key) => {
  const field = state.fields.find((f) => f.key === key)
  return field ? (field.value ?? null) : ABSENT
}
const valueOf = (state, attr) => (attr.startsWith('field:') ? fieldValue(state, attr.slice(6)) : (state[attr] ?? null))

/** Sets (or removes, ABSENT) a field, a new one after the field it follows on the phone. */
function setField(fields, key, value, phoneFields) {
  const at = fields.findIndex((f) => f.key === key)
  if (value === ABSENT) {
    if (at >= 0) fields.splice(at, 1)
    return
  }
  if (at >= 0) {
    fields[at] = { key, value }
    return
  }
  const before = phoneFields.slice(0, Math.max(0, phoneFields.findIndex((f) => f.key === key))).map((f) => f.key)
  const after = before.reverse().map((k) => fields.findIndex((f) => f.key === k)).find((i) => i >= 0)
  fields.splice(after === undefined ? (before.length ? fields.length : 0) : after + 1, 0, { key, value })
}

function setValue(state, attr, value, phoneFields = []) {
  if (attr.startsWith('field:')) setField(state.fields, attr.slice(6), value, phoneFields)
  else state[attr] = value === ABSENT ? null : value
}

const EQUIPMENT_ATTRS = ['serial_number', 'name', 'row_no', 'category', 'group_id']

/**
 * The server's data with what the phone changed (before → after) on top. A value the phone
 * changed that the server changed to something else is left as the server has it, and returned
 * as a conflict.
 */
function merge(before, after, server, attrs) {
  const conflicts = []
  const state = { ...server, ...(server.fields ? { fields: server.fields.map((f) => ({ ...f })) } : {}) }
  const all = [...attrs]
  if (before.fields) {
    const keys = new Set([...before.fields.map((f) => f.key), ...after.fields.map((f) => f.key)])
    for (const key of keys) all.push(`field:${key}`)
  }
  for (const attr of all) {
    const [b, a, s] = [valueOf(before, attr), valueOf(after, attr), valueOf(server, attr)]
    if (sameValue(b, a)) continue
    if (sameValue(s, b) || sameValue(s, a)) setValue(state, attr, a, after.fields)
    else conflicts.push({ attr, phone: a, server: s })
  }
  // Nothing else changed the fields: they keep the phone's order
  if (before.fields && JSON.stringify(server.fields) === JSON.stringify(before.fields) && !conflicts.some((c) => c.attr.startsWith('field:'))) state.fields = after.fields.map((f) => ({ ...f }))
  return { state, conflicts }
}

const sameState = (a, b, attrs) => attrs.every((attr) => sameValue(valueOf(a, attr), valueOf(b, attr))) && (!a.fields || JSON.stringify(a.fields) === JSON.stringify(b.fields))

/** Where the records of each kind are kept (offlineEdit.js toModel). */
const SCAN_MAPS = { scan_folder: 'scanFolders', scan_document: 'scanDocuments', scan_row: 'scanRows' }
const SCAN_DOCUMENT_ATTRS = ['title', 'duplicate_scope']

const cellsOf = (state) => JSON.stringify([...state.fields].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((f) => [f.key, f.value ?? null]))
const sameRow = (a, b) => sameValue(a.code, b.code) && cellsOf(a) === cellsOf(b)

/** A row's edit: its text and every cell (a cell another state has and this one not is emptied). */
function scanRowBody(state, others) {
  const cells = {}
  for (const other of others) for (const f of other?.fields || []) cells[f.key] = null
  for (const f of state.fields) cells[f.key] = f.value
  return { code: state.code ?? null, cells }
}

const scanDocumentBody = (state) => ({ title: state.title, duplicate_scope: state.duplicate_scope, columns: state.fields.map((f) => ({ key: f.key, label: f.value })) })

const equipmentBody = (state) => ({ serial_number: state.serial_number, name: state.name, row_no: state.row_no, category: state.category, group_id: state.group_id, fields: state.fields })

/** What a draft's page edits: the recipient and template, and the template's fields (merged one by one). */
const VOUCHER_ATTRS = ['recipient', 'template_id']
const voucherFields = (state) => Object.fromEntries(state.fields.map((f) => [f.key, f.value ?? null]))
const sameFields = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort())

/* ---------- The sync */

/** Which change goes where; bulk changes list the equipment they change in ids. */
const ROUTES = [
  ['POST', /^\/api\/equipment$/, 'createEquipment'],
  ['PUT', /^\/api\/equipment\/(\d+)$/, 'updateEquipment'],
  ['DELETE', /^\/api\/equipment\/(\d+)$/, 'deleteEquipment'],
  ['POST', /^\/api\/equipment\/bulk-delete$/, 'bulkDelete', true],
  ['POST', /^\/api\/equipment\/bulk-update$/, 'bulkUpdate', true],
  ['POST', /^\/api\/equipment\/(\d+)\/photo$/, 'photo'],
  ['DELETE', /^\/api\/equipment\/(\d+)\/photo$/, 'photo'],
  ['POST', /^\/api\/equipment\/(\d+)\/(maintenance|maintenance-records|issues)$/, 'addToEquipment'],
  ['PUT', /^\/api\/maintenance\/(\d+)$/, 'schedule'],
  ['DELETE', /^\/api\/maintenance\/(\d+)$/, 'schedule'],
  ['POST', /^\/api\/maintenance\/(\d+)\/complete$/, 'complete'],
  ['POST', /^\/api\/issues\/(\d+)\/close$/, 'closeIssue'],
  ['POST', /^\/api\/groups$/, 'createGroup'],
  ['PUT', /^\/api\/groups\/(\d+)$/, 'updateGroup'],
  ['DELETE', /^\/api\/groups\/(\d+)$/, 'deleteGroup'],
  ['POST', /^\/api\/groups\/assign$/, 'assign', true],
  ['POST', /^\/api\/boxes$/, 'createBox'],
  ['PUT', /^\/api\/boxes\/(\d+)$/, 'updateBox'],
  ['DELETE', /^\/api\/boxes\/(\d+)$/, 'deleteBox'],
  ['POST', /^\/api\/boxes\/(\d+)\/equipment$/, 'boxItems', true],
  ['DELETE', /^\/api\/boxes\/(\d+)\/equipment\/(\d+)$/, 'boxItems'],
  ['POST', /^\/api\/boxes\/(\d+)\/equipment\/remove$/, 'boxItems', true],
  ['POST', /^\/api\/scan-folders$/, 'createScanFolder'],
  ['PUT', /^\/api\/scan-folders\/(\d+)$/, 'updateScanFolder'],
  ['DELETE', /^\/api\/scan-folders\/(\d+)$/, 'deleteScanFolder'],
  ['POST', /^\/api\/scan-documents$/, 'createScanDocument'],
  ['PUT', /^\/api\/scan-documents\/(\d+)$/, 'updateScanDocument'],
  ['DELETE', /^\/api\/scan-documents\/(\d+)$/, 'deleteScanDocument'],
  ['POST', /^\/api\/scan-documents\/(\d+)\/scan$/, 'scanCode'],
  ['POST', /^\/api\/scan-documents\/(\d+)\/rows$/, 'addScanRow'],
  ['PUT', /^\/api\/scan-documents\/(\d+)\/rows\/(\d+)$/, 'updateScanRow'],
  ['DELETE', /^\/api\/scan-documents\/(\d+)\/rows\/(\d+)$/, 'deleteScanRow'],
  ['POST', /^\/api\/vouchers$/, 'voucherCreate'],
  ['PUT', /^\/api\/vouchers\/(\d+)$/, 'voucherUpdate'],
  ['DELETE', /^\/api\/vouchers\/(\d+)$/, 'voucherDelete'],
  ['POST', /^\/api\/vouchers\/(\d+)\/replace$/, 'voucherReplace'],
  ['POST', /^\/api\/vouchers\/(\d+)\/items$/, 'voucherAdd'],
  ['DELETE', /^\/api\/vouchers\/(\d+)\/items\/(\d+)$/, 'voucherRemove'],
  ['POST', /^\/api\/vouchers\/(\d+)\/issue$/, 'voucherIssue'],
  ['POST', /^\/api\/vouchers\/(\d+)\/print$/, 'voucherPrint'],
  ['POST', /^\/api\/vouchers\/(\d+)\/return$/, 'voucherReturn'],
  ['POST', /^\/api\/vouchers\/(\d+)\/return-all$/, 'voucherReturnAll'],
  ['POST', /^\/api\/vouchers\/return$/, 'voucherReturnAny'],
]

/** Vouchers go after everything else, in the order they were made: issued ones are numbered in that order. */
const isVoucherChange = (record) => routeOf(record.change)[2].startsWith('voucher')
/** «Return all» sent unit by unit (the server had more out than the phone knew of): a key per unit, by the phone's ids. */
const unitKey = (record, custody) => `${record.change.key}:u${custody.equipment_id}`
const unitKeys = (record) => (routeOf(record.change)?.[2] === 'voucherReturnAll' ? (record.result.info?.custodies || []).map((c) => unitKey(record, c)) : [])

const isIssue = (record) => routeOf(record.change)[2] === 'voucherIssue'

const routeOf = (change) => ROUTES.find(([method, pattern]) => method === change.method && pattern.test(change.path))
const pathIds = (change) => change.path.match(routeOf(change)[1]).slice(1).filter((part) => /^\d+$/.test(part)).map(Number)
/** An item added on the phone is known by its phone id; one from the copy by type and id. */
const depKey = (type, id) => (isTempId(id) ? `t:${id}` : keyOf(type, id))

/**
 * Sends the phone's changes. `ask(conflicts)` shows the open questions and resolves to the answers
 * ({ [id]: { choice, value } }); `onProgress({ step, done, total })`.
 * Returns what happened: { sent, skipped, dropped: [...], failed: [...] }.
 */
export async function syncChanges({ token, ask, onProgress = () => {} }) {
  return syncFrom({ token, ask, onProgress, saved: await readSavedCopy(), changes: await readSavedChanges() })
}

/** The same, for these changes made on this copy. */
export async function syncFrom({ token, ask, onProgress = () => {}, saved, changes }) {
  if (!saved || !changes.length) return { sent: 0, skipped: 0, merged: 0, dropped: [], failed: [], notes: [], prints: null }
  const sync = new Sync(token, saved, changes, onProgress)
  await sync.run(ask)
  return sync.report
}

class Sync {
  constructor(token, saved, changes, onProgress) {
    this.token = token
    this.onProgress = onProgress
    this.base = toModel(saved)
    const { records, final, last } = replay(saved, changes)
    this.records = records
    /** This copy of the data: what it brings back has the same keys in every sync of it. */
    this.copy = saved.generated_at || records[0]?.change.key
    this.startedAt = Date.now()
    /** Brought back by an earlier sync of this copy and deleted again since: made again. */
    this.anew = new Set()
    this.final = final
    this.last = last
    /** Phone id → server id (added on the phone, or a box or group made again). */
    this.ids = new Map()
    /** Decided at the end: what depends on these waits. */
    this.waiting = new Set()
    this.dropped = new Set()
    this.deferred = []
    this.conflicts = []
    /** Rows the phone scanned that the server already had (the same code): one row now. */
    this.merged = new Set()
    /** Rows added and deleted again on the phone: never sent, nor what was done to them. */
    this.vanished = new Set()
    /** Prints asked for on the phone: sent at the very end, once every voucher has its number. */
    this.prints = []
    /** Units someone else holds now, by `${phone voucher}:${server equipment}`: 'move' or 'keep'. */
    this.heldAnswers = new Map()
    this.asking = new Set()
    /** Issues waiting for an answer (change ids): later issues wait for them, to keep the numbers in order. */
    this.issuesWaiting = new Set()
    this.report = { sent: 0, skipped: 0, merged: 0, dropped: [], failed: [], notes: [], prints: null }
    this.done = 0
  }

  async run(ask) {
    this.onProgress({ step: 'server' })
    this.serverAtStart = toModel(await this.loadServer())
    // A sync cut off before: what already went through is not asked about again
    const done = await call('POST', '/api/offline/done', { token: this.token, body: { keys: this.records.flatMap((r) => [r.change.key, ...unitKeys(r)]) } })
    if (!ok(done)) throw new SyncStopped('sync_server_error', errorOf(done))
    this.saved = new Set(done.json.done)
    for (const record of [...this.records.filter((r) => !isVoucherChange(r)), ...this.records.filter(isVoucherChange)]) {
      this.onProgress({ step: 'send', done: this.done, total: this.records.length })
      await this.process(record)
      this.done++
    }
    while (this.conflicts.length) {
      const raised = this.conflicts
      this.conflicts = []
      const conflicts = await this.restoredBefore(raised)
      if (conflicts.length) {
        const answers = await ask(conflicts.map((c) => c.question))
        this.onProgress({ step: 'send', done: this.done, total: this.records.length })
        await this.resolve(conflicts, answers)
      }
      // Equipment brought back is not in the data the sync keeps up to date
      if (this.stale) await this.loadServer()
      this.stale = false
      const deferred = this.deferred
      this.deferred = []
      for (const record of deferred) await this.process(record)
    }
    for (const record of this.deferred) this.drop(record, 'sync_depends_on_dropped')
    await this.sendPrints()
    this.onProgress({ step: 'send', done: this.records.length, total: this.records.length })
  }

  /** The server's data now (the same copy a phone downloads). */
  async loadServer() {
    const res = await call('GET', '/api/offline/snapshot', { token: this.token })
    if (!ok(res)) throw new SyncStopped('sync_server_error', errorOf(res))
    this.server = toModel(res.json)
    // Issued vouchers are numbered here as the server numbers them
    this.server.numbered = true
    return res.json
  }

  serverId(id) {
    if (this.ids.has(id)) return this.ids.get(id)
    return isTempId(id) ? null : id
  }

  exists(type, id) {
    if (id == null) return false
    if (type === 'equipment') return this.server.equipment.has(id)
    if (type === 'box') return this.server.boxes.has(id)
    if (type === 'group') return this.server.groups.has(id)
    if (type === 'schedule') return [...this.server.maintenance.values()].some((m) => m.schedules.some((s) => s.id === id))
    if (type === 'issue') return [...this.server.issues.values()].some((list) => list.some((i) => i.id === id))
    if (SCAN_MAPS[type]) return this.server[SCAN_MAPS[type]].has(id)
    if (type === 'voucher') return !!this.server.vouchers?.has(id)
    return false
  }

  /** What must be settled before a change can go (must), and the items of a bulk change (items: one gone is left out). */
  deps(record) {
    if (isVoucherChange(record)) return this.voucherDeps(record)
    const { change, result } = record
    const bulk = routeOf(change)[3]
    const must = new Set()
    const items = new Set()
    const temps = (value, into) => {
      if (typeof value === 'number' && isTempId(value)) into.add(`t:${value}`)
      else if (Array.isArray(value)) value.forEach((v) => temps(v, into))
    }
    for (const id of pathIds(change)) if (isTempId(id)) must.add(`t:${id}`)
    for (const [key, value] of Object.entries(change.body || {})) temps(value, bulk && (key === 'ids' || key === 'group_ids') ? items : must)
    // Document rows deleted with their equipment: waited for when not synced yet; gone already is no reason to keep the equipment
    const withRows = !!change.body?.with_rows
    for (const [type, id] of result.touched || []) ((bulk && type === 'equipment') || (withRows && SCAN_MAPS[type]) ? items : must).add(depKey(type, id))
    return { must, items }
  }

  async process(record) {
    // What it adds itself waited with it, not for it
    for (const id of record.change.ids || []) this.waiting.delete(`t:${id}`)
    this.issuesWaiting.delete(record.change.id)
    const { must, items } = this.deps(record)
    if (record.result.status >= 400) return this.drop(record, 'sync_no_longer_applies')
    if ([...must].some((key) => this.vanished.has(key))) return this.skip()
    if ([...must].some((key) => this.dropped.has(key))) return this.drop(record, 'sync_depends_on_dropped')
    if ([...must, ...items].some((key) => this.waiting.has(key))) return this.defer(record)
    if (this.saved.has(record.change.key)) return this.again(record)
    // Issued vouchers are numbered in the order they were issued on the phone: one waits for an earlier one
    if (isIssue(record) && [...this.issuesWaiting].some((id) => id < record.change.id)) return this.defer(record)
    await this[routeOf(record.change)[2]](record, ...pathIds(record.change))
  }

  /** Saved by a sync that was cut off: sent again only for its answer (the ids it gave). */
  async again(record) {
    const { change } = record
    const path = change.path.replace(/\d+/g, (id) => String(this.serverId(Number(id)) ?? id))
    const res = await this.send(record, change.method, path, change.method === 'DELETE' ? undefined : this.mapBody(change.body))
    if (!ok(res)) return
    if (routeOf(change)[2] === 'scanCode') return this.scanned(res, this.serverId(pathIds(change)[0]), change.ids?.[0])
    if (isVoucherChange(record)) return this.voucherAgain(record, res)
    this.created(record, res)
  }

  drop(record, reason) {
    this.report.dropped.push({ id: record.change.id, effect: record.result.effect, reason })
    for (const id of record.change.ids || []) this.dropped.add(`t:${id}`)
  }

  defer(record) {
    this.deferred.push(record)
    for (const id of record.change.ids || []) this.waiting.add(`t:${id}`)
    if (isIssue(record)) this.issuesWaiting.add(record.change.id)
  }

  skip() {
    this.report.skipped++
  }

  fail(record, res) {
    this.report.failed.push({ id: record.change.id, effect: record.result.effect, error: errorOf(res) })
    for (const id of record.change.ids || []) this.dropped.add(`t:${id}`)
  }

  /**
   * Sends one request of a change, as the person who made it, when they made it. `emulate`: the
   * server's data here is kept up to date by doing the same to it (a scan does that itself).
   */
  async send(record, method, path, body, suffix = '', { emulate = true, key = record.change.key + suffix } = {}) {
    const { change } = record
    const hasFile = body && Object.values(body).some((v) => v?.file)
    let payload = body
    if (hasFile) {
      payload = new FormData()
      for (const [key, value] of Object.entries(body)) {
        if (value == null) continue
        if (value.file) {
          const blob = await readSavedFile(value.file)
          if (blob) payload.append(key, blob, value.name || 'photo.jpg')
        } else if (Array.isArray(value)) value.forEach((v) => payload.append(`${key}[]`, String(v)))
        else payload.append(key, String(value))
      }
    }
    const res = await call(method, path, {
      token: this.token,
      body: method === 'DELETE' && !body ? undefined : payload,
      headers: { 'X-Offline-Change': key, 'X-Offline-User': String(change.user?.id ?? ''), 'X-Offline-At': change.at },
    })
    // Applied to the server's data here as the server applied it, for the next changes
    if (emulate && ok(res) && !res.replayed) applyChange(this.server, { ...change, method, path, body: body ?? {}, ids: this.createdIds(path, res) }, { replay: true })
    if (ok(res)) this.report.sent++
    return res
  }

  createdIds(path, res) {
    // A voucher (a correction comes with its units), the units added to one
    if (/^\/api\/vouchers(\/\d+\/replace)?$/.test(path)) return res.json?.voucher ? [res.json.voucher.id, ...(path.endsWith('/replace') ? res.json.items.map((i) => i.id) : [])] : []
    if (/^\/api\/vouchers\/\d+\/items$/.test(path)) return res.json?.added || []
    if (path.startsWith('/api/vouchers')) return []
    const id = res.json?.record?.id ?? res.json?.id
    return id == null ? [] : [id]
  }

  created(record, res) {
    const id = res.json?.record?.id ?? res.json?.row?.id ?? res.json?.id
    const phoneId = record.change.ids?.[0]
    if (phoneId != null && id != null) this.ids.set(phoneId, id)
  }

  /** A server id, or the change waits (an open question) or is dropped (gone). */
  target(record, type, phoneId) {
    const id = this.serverId(phoneId)
    if (this.exists(type, id)) return id
    if (isTempId(phoneId) || id == null) this.drop(record, 'sync_depends_on_dropped')
    else this.gone(record, type, phoneId)
    return null
  }

  /** Changed on the phone, deleted on the server: bring it back, or leave it deleted. */
  gone(record, type, id) {
    ;[type, id] = this.goneRoot(type, id)
    // Deleted on the phone later too: nothing to ask
    const final = { equipment: this.final.equipment, box: this.final.boxes, group: this.final.groups, ...Object.fromEntries(Object.entries(SCAN_MAPS).map(([t, map]) => [t, this.final[map]])) }[type]
    if (!final.has(id)) return this.skip()
    const key = keyOf(type, id)
    if (this.dropped.has(key)) return this.drop(record, 'sync_depends_on_dropped')
    if (!this.waiting.has(key)) {
      this.waiting.add(key)
      this.ask({ kind: `${type}_deleted`, type, id, label: this.label(type, id), record })
    }
    this.defer(record)
  }

  /** A row whose document is gone too is asked about as its document; a document whose folder is gone, as its folder. */
  goneRoot(type, id) {
    const phone = (map) => this.final[map].get(id) || this.base[map].get(id)
    if (type === 'scan_row') {
      const doc = phone('scanRows')?.scan_document_id
      if (doc != null && !this.exists('scan_document', this.serverId(doc))) return this.goneRoot('scan_document', doc)
    }
    if (type === 'scan_document') {
      const folder = phone('scanDocuments')?.scan_folder_id
      if (folder != null && !this.exists('scan_folder', this.serverId(folder))) return ['scan_folder', folder]
    }
    return [type, id]
  }

  ask(conflict) {
    this.asked = (this.asked || 0) + 1
    const question = { id: String(this.asked), kind: conflict.kind, label: conflict.label, ...conflict.show }
    this.conflicts.push({ ...conflict, question })
  }

  label(type, id, phoneId = id) {
    if (type === 'voucher') return this.voucherLabel(phoneId, id)
    if (type === 'equipment') {
      for (const [m, key] of [[this.final, phoneId], [this.server, id], [this.base, phoneId]]) {
        const e = m.equipment.get(key)
        if (e) return equipmentLabel(m, e)
      }
      return `#${id}`
    }
    if (type === 'box') return (this.final.boxes.get(phoneId) || this.server.boxes.get(id) || this.base.boxes.get(phoneId))?.number ?? `#${id}`
    if (SCAN_MAPS[type]) {
      const pick = (map, server, phone) => this.final[map].get(phone) || this.server[map].get(server) || this.base[map].get(phone)
      const item = pick(SCAN_MAPS[type], id, phoneId)
      if (type === 'scan_folder') return item?.name ?? `#${id}`
      if (type === 'scan_document') return item?.title ?? `#${id}`
      const doc = item && pick('scanDocuments', item.scan_document_id, item.scan_document_id)
      return [doc?.title, item?.code].filter(Boolean).join(' · ') || `#${id}`
    }
    return (this.final.groups.get(phoneId) || this.server.groups.get(id) || this.base.groups.get(phoneId))?.name ?? `#${id}`
  }

  groupName(m, id) {
    return id == null ? null : (m.groups.get(id)?.name ?? null)
  }

  /** Both sides changed these values: the person picks one at the end (the latest phone value counts). */
  conflictsOn(record, type, id, phoneId, conflicts) {
    for (const c of conflicts) {
      const same = this.conflicts.find((x) => x.kind === 'field' && x.type === type && x.id === id && x.attr === c.attr)
      const template = (value) => this.server.voucherSettings?.templates.find((x) => x.id === Number(value))?.name ?? value
      const shown = (value) => (value === ABSENT ? null : c.attr === 'group_id' ? this.groupName(this.server, value) : c.attr === 'template_id' && value != null ? template(value) : value)
      const show = { type, attr: c.attr, attrName: this.attrName(type, id, phoneId, c.attr), phone: shown(c.phone), server: shown(c.server), removedOnPhone: c.phone === ABSENT, removedOnServer: c.server === ABSENT, user: record.change.user?.name ?? null }
      if (same) {
        Object.assign(same, { phone: c.phone, record })
        Object.assign(same.question, show)
      } else this.ask({ kind: 'field', type, id, attr: c.attr, phone: c.phone, record, label: this.label(type, id, phoneId), show })
    }
  }

  /** A scan document's column as its table names it (null: the pages name it). */
  attrName(type, id, phoneId, attr) {
    const columnOf = (doc, key) => doc?.columns.find((c) => c.key === key)?.label
    if (type === 'scan_row') {
      const key = attr.startsWith('field:') ? attr.slice(6) : attr
      const doc = this.server.scanDocuments.get(this.server.scanRows.get(id)?.scan_document_id)
      return columnOf(doc, key) ?? key
    }
    if (type === 'scan_document' && attr.startsWith('field:')) return columnOf(this.final.scanDocuments.get(phoneId), attr.slice(6)) ?? columnOf(this.server.scanDocuments.get(id), attr.slice(6)) ?? attr.slice(6)
    // A voucher's field, as its template names it
    if (type === 'voucher' && attr.startsWith('field:')) {
      const key = attr.slice(6)
      for (const m of [this.final, this.server]) {
        const page = m.data.vouchers?.pages?.[m === this.final ? phoneId : id]
        const field = page?.layout?.fields?.find((f) => f.key === key)
        if (field) return field.label
      }
      return key
    }
    return null
  }

  /** Where an item's edit is sent, and what with. */
  pathOf(type, id) {
    if (type === 'voucher') return `/api/vouchers/${id}`
    if (type === 'scan_row') return `/api/scan-documents/${this.server.scanRows.get(id)?.scan_document_id}/rows/${id}`
    return `${{ equipment: '/api/equipment', box: '/api/boxes', group: '/api/groups', scan_folder: '/api/scan-folders', scan_document: '/api/scan-documents' }[type]}/${id}`
  }

  bodyOf(type, state, server) {
    if (type === 'equipment') return equipmentBody(state)
    if (type === 'box') return boxState(state)
    if (type === 'group') return groupState(state)
    if (type === 'scan_folder') return { name: state.name }
    if (type === 'scan_document') return scanDocumentBody(state)
    if (type === 'voucher') return this.voucherBody(state)
    return scanRowBody(state, [server])
  }

  /** The states the phone had before and after a change, with its own ids as the server's. */
  states(record, type, phoneId) {
    const map = (state) => (state && type === 'equipment' && state.group_id != null ? { ...state, group_id: this.serverId(state.group_id) ?? state.group_id } : state)
    return [map(record.before.get(keyOf(type, phoneId))), map(record.after.get(keyOf(type, phoneId)))]
  }

  mapBody(body) {
    const map = (value, list) => {
      if (Array.isArray(value)) return value.map((v) => map(v, true)).filter((v) => !list || v != null)
      if (typeof value === 'number' && isTempId(value)) return this.serverId(value)
      return value
    }
    return Object.fromEntries(Object.entries(body || {}).map(([key, value]) => [key, map(value, false)]))
  }

  /* --- Equipment */

  async createEquipment(record) {
    const body = this.mapBody(record.change.body)
    const res = await this.send(record, 'POST', '/api/equipment', body)
    if (ok(res)) return this.created(record, res)
    if (errorOf(res) === 'serial_taken') {
      const phoneId = record.change.ids[0]
      this.waiting.add(`t:${phoneId}`)
      const owner = [...this.server.equipment.values()].find((e) => e.parent_id == null && String(e.serial_number).toLowerCase() === String(body.serial_number).trim().toLowerCase())
      return this.ask({ kind: 'serial_taken', type: 'equipment', phoneId, record, label: this.label('equipment', phoneId), owner: owner?.id, show: { value: String(body.serial_number ?? '').trim(), other: owner ? equipmentLabel(this.server, owner) : null } })
    }
    this.fail(record, res)
  }

  async updateEquipment(record, phoneId) {
    const id = this.target(record, 'equipment', phoneId)
    if (id == null) return
    const [before, after] = this.states(record, 'equipment', phoneId)
    const server = stateOf(this.server, 'equipment', id)
    const { state, conflicts } = merge(before, after, server, EQUIPMENT_ATTRS)
    this.conflictsOn(record, 'equipment', id, phoneId, conflicts)
    if (sameState(state, server, EQUIPMENT_ATTRS)) return this.skip()
    const res = await this.send(record, 'PUT', `/api/equipment/${id}`, equipmentBody(state))
    if (!ok(res)) this.fail(record, res)
  }

  /** Changed on the server since the phone saved its copy (by someone else: this sync is not counted). */
  changedOnServer(type, id) {
    const then = stampOf(this.base, type, id)
    const now = stampOf(this.serverAtStart, type, id)
    return !!then && !!now && then !== now
  }

  /** What a delete says besides the equipment: their document rows go too. */
  deleteBody(record) {
    return record.change.body?.with_rows ? { with_rows: true } : undefined
  }

  /** The equipment, or one of the document rows deleted with it, was edited on the server meanwhile. */
  deletedButChanged(record, id) {
    if (this.changedOnServer('equipment', id)) return true
    if (!this.deleteBody(record)) return false
    return documentRows(this.server.equipment.values(), this.server.scanRows.values(), [id]).some((row) => this.changedOnServer('scan_row', row.id))
  }

  async deleteEquipment(record, phoneId) {
    const id = this.serverId(phoneId)
    if (!this.exists('equipment', id)) return this.skip()
    if (!isTempId(phoneId) && this.deletedButChanged(record, id)) return this.ask({ kind: 'changed_deleted', type: 'equipment', ids: [id], record, label: this.label('equipment', id) })
    const res = await this.send(record, 'DELETE', `/api/equipment/${id}`, this.deleteBody(record))
    if (!ok(res)) this.fail(record, res)
  }

  async bulkDelete(record) {
    const ids = []
    for (const phoneId of record.change.body.ids || []) {
      const id = this.serverId(Number(phoneId))
      if (!this.exists('equipment', id) || ids.includes(id)) continue
      if (!isTempId(phoneId) && this.deletedButChanged(record, id)) this.ask({ kind: 'changed_deleted', type: 'equipment', ids: [id], record, label: this.label('equipment', id) })
      else ids.push(id)
    }
    if (!ids.length) return this.skip()
    const res = await this.send(record, 'POST', '/api/equipment/bulk-delete', { ids, ...this.deleteBody(record) })
    if (!ok(res)) this.fail(record, res)
  }

  /** A bulk change of one value (a field, the category, the group): each equipment merged on its own. */
  async bulk(record, attr, path, body) {
    const ids = []
    for (const phoneId of (record.change.body.ids || []).map(Number)) {
      const id = this.serverId(phoneId)
      if (!this.exists('equipment', id) || ids.includes(id)) continue
      const [before, after] = this.states(record, 'equipment', phoneId)
      // Not changed by it on the phone (already so, or an accessory)
      if (!before || !after || sameValue(valueOf(before, attr), valueOf(after, attr))) continue
      const server = stateOf(this.server, 'equipment', id)
      const now = valueOf(server, attr)
      if (sameValue(now, valueOf(after, attr))) continue
      if (sameValue(now, valueOf(before, attr))) ids.push(id)
      else this.conflictsOn(record, 'equipment', id, phoneId, [{ attr, phone: valueOf(after, attr), server: now }])
    }
    if (!ids.length) return this.skip()
    const res = await this.send(record, 'POST', path, { ...body, ids })
    if (!ok(res)) this.fail(record, res)
  }

  bulkUpdate(record) {
    const { action, key } = record.change.body
    return this.bulk(record, action === 'category' ? 'category' : `field:${String(key ?? '').trim()}`, '/api/equipment/bulk-update', this.mapBody(record.change.body))
  }

  assign(record) {
    const body = this.mapBody(record.change.body)
    if (body.group_id != null && !this.exists('group', body.group_id)) return this.drop(record, 'sync_depends_on_dropped')
    return this.bulk(record, 'group_id', '/api/groups/assign', body)
  }

  async photo(record, phoneId) {
    const id = this.target(record, 'equipment', phoneId)
    if (id == null) return
    const [before, after] = this.states(record, 'equipment', phoneId)
    const now = stateOf(this.server, 'equipment', id).photo
    if (now === after.photo) return this.skip()
    if (now !== before.photo) return this.ask({ kind: 'photo', type: 'equipment', id, record, label: this.label('equipment', id, phoneId), show: { removed: record.change.method === 'DELETE' } })
    await this.sendPhoto(record, id)
  }

  async sendPhoto(record, id) {
    const res = await this.send(record, record.change.method, `/api/equipment/${id}/photo`, record.change.method === 'DELETE' ? undefined : record.change.body)
    if (!ok(res)) this.fail(record, res)
  }

  async addToEquipment(record, phoneId) {
    const id = this.target(record, 'equipment', phoneId)
    if (id == null) return
    const what = record.change.path.split('/').pop()
    const res = await this.send(record, 'POST', `/api/equipment/${id}/${what}`, record.change.body)
    if (ok(res)) this.created(record, res)
    else this.fail(record, res)
  }

  async schedule(record, phoneId) {
    const id = this.serverId(phoneId)
    // Done or removed on the server meanwhile
    if (!this.exists('schedule', id)) return this.skip()
    const res = await this.send(record, record.change.method, `/api/maintenance/${id}`, record.change.method === 'DELETE' ? undefined : record.change.body)
    if (!ok(res)) this.fail(record, res)
  }

  /** The work was done: when the date is gone on the server, it is still logged. */
  async complete(record, phoneId) {
    const id = this.serverId(phoneId)
    if (this.exists('schedule', id)) {
      const res = await this.send(record, 'POST', `/api/maintenance/${id}/complete`, record.change.body)
      if (ok(res)) return this.created(record, res)
      return this.fail(record, res)
    }
    const [type, equipmentId] = (record.result.touched || []).find(([t]) => t === 'equipment') || []
    if (type == null) return this.skip()
    const target = this.target(record, 'equipment', equipmentId)
    if (target == null) return
    const { notes = null, cost = null } = record.change.body
    const done = record.change.body.done_at || record.change.at.slice(0, 10)
    const res = await this.send(record, 'POST', `/api/equipment/${target}/maintenance-records`, { title: record.result.effect.title, done_at: done, notes, cost })
    if (ok(res)) this.created(record, res)
    else this.fail(record, res)
  }

  async closeIssue(record, phoneId) {
    const id = this.serverId(phoneId)
    if (!this.exists('issue', id)) return this.skip()
    const res = await this.send(record, 'POST', `/api/issues/${id}/close`, record.change.body)
    // Closed on the server too
    if (!ok(res) && errorOf(res) !== 'already_closed') this.fail(record, res)
  }

  /* --- Groups and boxes */

  async create(record, type, path, taken) {
    const res = await this.send(record, 'POST', path, this.mapBody(record.change.body))
    if (ok(res)) return this.created(record, res)
    if (errorOf(res) === taken) {
      const phoneId = record.change.ids[0]
      this.waiting.add(`t:${phoneId}`)
      const field = type === 'box' ? 'number' : 'name'
      const value = String(record.change.body[field] ?? '').trim()
      const owner = type === 'box' ? [...this.server.boxes.values()].find((b) => b.number.toLowerCase() === value.toLowerCase()) : [...this.server.groups.values()].find((g) => g.name.toLowerCase() === value.toLowerCase())
      return this.ask({ kind: `${type}_taken`, type, phoneId, record, owner: owner?.id, label: value, show: { value } })
    }
    this.fail(record, res)
  }

  createGroup(record) {
    return this.create(record, 'group', '/api/groups', 'group_name_taken')
  }

  createBox(record) {
    return this.create(record, 'box', '/api/boxes', 'box_number_taken')
  }

  async update(record, type, phoneId, attrs, path) {
    const id = this.target(record, type, phoneId)
    if (id == null) return
    const [before, after] = this.states(record, type, phoneId)
    const server = stateOf(this.server, type, id)
    const { state, conflicts } = merge(before, after, server, attrs)
    this.conflictsOn(record, type, id, phoneId, conflicts)
    if (sameState(state, server, attrs)) return this.skip()
    const res = await this.send(record, 'PUT', `${path}/${id}`, Object.fromEntries(attrs.map((attr) => [attr, state[attr]])))
    if (!ok(res)) this.fail(record, res)
  }

  updateGroup(record, phoneId) {
    return this.update(record, 'group', phoneId, ['name', 'voucher_code', 'voucher_name'], '/api/groups')
  }

  updateBox(record, phoneId) {
    return this.update(record, 'box', phoneId, ['number', 'name', 'weight'], '/api/boxes')
  }

  async remove(record, type, phoneId, path) {
    const id = this.serverId(phoneId)
    if (!this.exists(type, id)) return this.skip()
    const res = await this.send(record, 'DELETE', `${path}/${id}`)
    if (!ok(res)) this.fail(record, res)
  }

  deleteGroup(record, phoneId) {
    return this.remove(record, 'group', phoneId, '/api/groups')
  }

  deleteBox(record, phoneId) {
    return this.remove(record, 'box', phoneId, '/api/boxes')
  }

  /** Into or out of a box: equipment gone on the server is left out. */
  async boxItems(record, phoneBox, phoneItem) {
    const adding = record.change.method === 'POST' && !record.change.path.endsWith('/remove')
    const box = adding ? this.target(record, 'box', phoneBox) : this.serverId(phoneBox)
    if (box == null || !this.exists('box', box)) return adding ? undefined : this.skip()
    let res
    if (phoneItem != null) {
      const item = this.serverId(phoneItem)
      if (!this.exists('equipment', item)) return this.skip()
      res = await this.send(record, 'DELETE', `/api/boxes/${box}/equipment/${item}`)
    } else {
      const body = this.mapBody(record.change.body)
      const ids = (body.ids || []).filter((id) => this.exists('equipment', id))
      const groups = (body.group_ids || []).filter((id) => this.exists('group', id))
      if (!ids.length && !groups.length) return this.skip()
      res = await this.send(record, 'POST', record.change.path.replace(/\/boxes\/\d+\//, `/boxes/${box}/`), adding ? { ids, group_ids: groups } : { ids })
    }
    if (!ok(res)) this.fail(record, res)
  }

  /* --- Scan documents */

  createScanFolder(record) {
    return this.createScan(record, '/api/scan-folders', this.mapBody(record.change.body))
  }

  async createScan(record, path, body) {
    const res = await this.send(record, 'POST', path, body)
    if (ok(res)) return this.created(record, res)
    this.fail(record, res)
  }

  updateScanFolder(record, phoneId) {
    return this.update(record, 'scan_folder', phoneId, ['name'], '/api/scan-folders')
  }

  /** Deleted on the phone; asked about when someone changed it on the server meanwhile. */
  async deleteScan(record, type, phoneId) {
    const id = this.serverId(phoneId)
    if (!this.exists(type, id)) return this.skip()
    const path = this.pathOf(type, id)
    if (!isTempId(phoneId) && this.changedOnServer(type, id)) return this.ask({ kind: 'changed_deleted', type, paths: [path], record, label: this.label(type, id, phoneId), show: { type } })
    const res = await this.send(record, 'DELETE', path)
    if (!ok(res)) this.fail(record, res)
  }

  deleteScanFolder(record, phoneId) {
    return this.deleteScan(record, 'scan_folder', phoneId)
  }

  async createScanDocument(record) {
    const folder = this.target(record, 'scan_folder', Number(record.change.body.scan_folder_id))
    if (folder == null) return
    return this.createScan(record, '/api/scan-documents', { ...this.mapBody(record.change.body), scan_folder_id: folder })
  }

  async updateScanDocument(record, phoneId) {
    const id = this.target(record, 'scan_document', phoneId)
    if (id == null) return
    const [before, after] = this.states(record, 'scan_document', phoneId)
    const server = stateOf(this.server, 'scan_document', id)
    const { state, conflicts } = merge(before, after, server, SCAN_DOCUMENT_ATTRS)
    this.conflictsOn(record, 'scan_document', id, phoneId, conflicts)
    if (sameState(state, server, SCAN_DOCUMENT_ATTRS)) return this.skip()
    const res = await this.send(record, 'PUT', `/api/scan-documents/${id}`, scanDocumentBody(state))
    if (!ok(res)) this.fail(record, res)
  }

  deleteScanDocument(record, phoneId) {
    return this.deleteScan(record, 'scan_document', phoneId)
  }

  /** Added on the phone and deleted again there: nothing goes, nor what was done to it in between. */
  deletedOnPhone(record) {
    const row = record.change.ids?.[0]
    if (row == null || this.final.scanRows.has(row)) return false
    this.vanished.add(`t:${row}`)
    this.skip()
    return true
  }

  async scanCode(record, phoneDoc) {
    if (this.deletedOnPhone(record)) return
    const doc = this.target(record, 'scan_document', phoneDoc)
    if (doc == null) return
    const res = await this.send(record, 'POST', `/api/scan-documents/${doc}/scan`, this.withParent(record.change.body), '', { emulate: false })
    if (!ok(res)) return this.fail(record, res)
    this.scanned(res, doc, record.change.ids?.[0])
  }

  /** A body naming the main row an accessory row goes under, with the server's id for that row. */
  withParent(body) {
    if (body?.parent_id == null || body.parent_id === '') return body
    const id = this.serverId(Number(body.parent_id))
    return { ...body, parent_id: id ?? body.parent_id }
  }

  /** A code sent: the phone's row is the row the server added, or the one that already had the code (merged). */
  scanned(res, doc, phoneRow) {
    const { status, row } = res.json
    if (phoneRow != null) this.ids.set(phoneRow, row.id)
    if (status === 'duplicate') {
      this.merged.add(phoneRow)
      this.report.merged++
      this.report.sent--
    }
    if (!this.server.scanRows.has(row.id)) this.server.scanRows.set(row.id, scanRowFrom(row))
    const d = this.server.scanDocuments.get(doc)
    if (status === 'added' && !res.replayed && d) d.revision++
  }

  async addScanRow(record, phoneDoc) {
    if (this.deletedOnPhone(record)) return
    const doc = this.target(record, 'scan_document', phoneDoc)
    if (doc == null) return
    return this.createScan(record, `/api/scan-documents/${doc}/rows`, this.withParent({ ...(record.change.body?.parent_id != null ? { parent_id: record.change.body.parent_id } : {}) }))
  }

  /** The text and cells the phone changed; a cell both changed to different values is asked about. */
  async updateScanRow(record, phoneDoc, phoneRow) {
    const id = this.target(record, 'scan_row', phoneRow)
    if (id == null) return
    const [before, after] = this.states(record, 'scan_row', phoneRow)
    const server = stateOf(this.server, 'scan_row', id)
    const { state, conflicts } = merge(before, after, server, ['code'])
    this.conflictsOn(record, 'scan_row', id, phoneRow, conflicts)
    if (sameRow(state, server)) return this.skip()
    const res = await this.send(record, 'PUT', this.pathOf('scan_row', id), scanRowBody(state, [server, before, after]))
    if (!ok(res)) this.fail(record, res)
  }

  deleteScanRow(record, phoneDoc, phoneRow) {
    // Merged into a row someone else scanned: that row stays
    if (this.merged.has(phoneRow)) return this.skip()
    return this.deleteScan(record, 'scan_row', phoneRow)
  }

  /** Deleted on the server, brought back as the phone has it: a folder with its documents, a document with its rows. */
  async restoreScan(type, id, record, anew = this.anew.has(keyOf(type, id))) {
    const phone = (map) => [...this.final[map].values()].filter((x) => !isTempId(x.id))
    if (type === 'scan_folder') {
      const res = await this.send(record, 'POST', '/api/scan-folders', { name: this.final.scanFolders.get(id).name }, '', { key: this.restoreKey(type, id, anew) })
      if (!ok(res)) {
        this.fail(record, res)
        return false
      }
      this.ids.set(id, res.json.id)
      for (const doc of phone('scanDocuments').filter((d) => d.scan_folder_id === id).sort((a, b) => a.id - b.id)) await this.restoreScan('scan_document', doc.id, record, anew)
      return true
    }
    if (type === 'scan_document') {
      const doc = this.final.scanDocuments.get(id)
      const body = { scan_folder_id: this.serverId(doc.scan_folder_id), title: doc.title, columns: doc.columns, duplicate_scope: doc.duplicate_scope }
      const res = await this.send(record, 'POST', '/api/scan-documents', body, '', { key: this.restoreKey(type, id, anew) })
      if (!ok(res)) {
        this.fail(record, res)
        return false
      }
      this.ids.set(id, res.json.id)
      const rows = phone('scanRows').filter((r) => r.scan_document_id === id).sort((a, b) => a.position - b.position || a.id - b.id)
      for (const row of rows) await this.restoreRow(row, res.json.id, record, anew)
      return true
    }
    const row = this.final.scanRows.get(id)
    return this.restoreRow(row, this.serverId(row.scan_document_id), record, anew)
  }

  /** A row added again at the end of its document, as who scanned it, when they scanned it. */
  async restoreRow(row, doc, record, anew) {
    const as = { ...record, change: { ...record.change, at: row.scanned_at || record.change.at, user: row.scanner || record.change.user } }
    const key = this.restoreKey('scan_row', row.id, anew)
    // An accessory row goes back under its main row (brought back first: rows go in table order)
    const parent = row.parent_id != null ? this.withParent({ parent_id: row.parent_id }) : {}
    let res
    if (row.code != null) {
      res = await this.send(as, 'POST', `/api/scan-documents/${doc}/scan`, { code: row.code, ...parent }, '', { emulate: false, key })
      if (ok(res)) this.scanned(res, doc, row.id)
    } else {
      res = await this.send(as, 'POST', `/api/scan-documents/${doc}/rows`, parent, '', { key })
      if (ok(res)) this.ids.set(row.id, res.json.id)
    }
    if (!ok(res)) {
      this.fail(record, res)
      return false
    }
    const id = this.ids.get(row.id)
    const server = stateOf(this.server, 'scan_row', id)
    // Merged with a row someone else scanned: only its empty cells are filled in
    const cells = Object.fromEntries(scanRowState(row).fields.filter((f) => fieldValue(server, f.key) === ABSENT).map((f) => [f.key, f.value]))
    if (Object.keys(cells).length) {
      const put = await this.send(as, 'PUT', this.pathOf('scan_row', id), { cells }, '', { key: `${key}:cells` })
      if (!ok(put)) this.fail(record, put)
    }
    return true
  }

  /* --- Vouchers */

  /** A voucher is waited for and dropped by this key (its phone id, as for anything the phone added). */
  voucherKey(phoneId) {
    return depKey('voucher', phoneId)
  }

  voucherLabel(phoneId, id = this.serverId(phoneId)) {
    const v = this.final.vouchers?.get(phoneId) || this.server.vouchers?.get(id) || this.base.vouchers?.get(phoneId)
    // A draft with no recipient yet, made on the phone: the question names it as a draft
    const fallback = id != null && !isTempId(id) ? `#${id}` : ''
    return v ? [v.number, v.recipient].filter(Boolean).join(' · ') || fallback : fallback
  }

  /** The phone's voucher before and after a change. */
  voucherStates(record, phoneId) {
    const key = keyOf('voucher', phoneId)
    return [record.before.get(key), record.after.get(key)]
  }

  /** The equipment (phone ids) a voucher change is about. */
  voucherUnits(record) {
    const name = routeOf(record.change)[2]
    const [phoneId] = pathIds(record.change)
    if (name === 'voucherAdd' || name === 'voucherRemove') {
      const [before, after] = this.voucherStates(record, phoneId)
      const [from, to] = name === 'voucherAdd' ? [before, after] : [after, before]
      return (to?.items || []).filter((e) => !(from?.items || []).includes(e))
    }
    if (name === 'voucherIssue') return this.voucherStates(record, phoneId)[0]?.items || []
    return (record.result.info?.custodies || []).map((c) => c.equipment_id)
  }

  /** It needs its voucher (and the unit it takes off); the equipment it is about only waits for questions about it. */
  voucherDeps(record) {
    const must = new Set()
    const items = new Set()
    const [voucher, item] = pathIds(record.change)
    if (voucher != null) must.add(this.voucherKey(voucher))
    if (item != null && isTempId(item)) must.add(`t:${item}`)
    for (const e of this.voucherUnits(record)) items.add(depKey('equipment', e))
    return { must, items }
  }

  /**
   * The server's draft for this phone draft. Deleted on the server, or issued there meanwhile: the
   * person decides at the end (the phone's becomes a voucher of its own, or not), and it waits.
   */
  draftOf(record, phoneId) {
    const id = this.serverId(phoneId)
    const v = id != null ? this.server.vouchers?.get(id) : null
    if (v?.status === 'draft') return id
    if (id == null) {
      this.drop(record, 'sync_depends_on_dropped')
      return null
    }
    // Deleted on the phone later as well: nothing to ask
    if (!this.final.vouchers?.has(phoneId)) {
      this.skip()
      return null
    }
    const key = this.voucherKey(phoneId)
    if (!this.waiting.has(key)) {
      this.waiting.add(key)
      const phone = this.final.vouchers.get(phoneId)
      this.ask({
        kind: v ? 'voucher_issued_both' : 'voucher_deleted',
        type: 'voucher',
        id: phoneId,
        record,
        state: this.voucherStates(record, phoneId)[0],
        label: this.voucherLabel(phoneId),
        show: { number: v?.number ?? null, phoneIssued: phone.status !== 'draft' },
      })
    }
    this.defer(record)
    return null
  }

  /** The template on the server, or none (the default) when it is gone there. */
  voucherBody(state) {
    const template = state.template_id != null && this.server.voucherSettings?.templates.some((t) => t.id === Number(state.template_id)) ? Number(state.template_id) : null
    return { recipient: state.recipient ?? null, template_id: template, fields: voucherFields(state) }
  }

  /**
   * The server's ids of these units. One deleted on the server is asked about (brought back, or
   * left out) and the change waits; one the phone added and could not send is left out.
   */
  unitsOnServer(record, phoneIds) {
    const out = []
    let asked = false
    for (const e of phoneIds) {
      const id = this.serverId(e)
      if (this.exists('equipment', id)) {
        out.push(id)
        continue
      }
      const key = keyOf('equipment', e)
      if (isTempId(e) || id == null || this.dropped.has(key) || !this.final.equipment.has(e)) continue
      if (!this.waiting.has(key)) {
        this.waiting.add(key)
        this.ask({ kind: 'equipment_deleted', type: 'equipment', id: e, record, label: this.label('equipment', e) })
      }
      asked = true
    }
    if (!asked) return out
    this.defer(record)
    return null
  }

  async voucherCreate(record) {
    const res = await this.send(record, 'POST', '/api/vouchers', this.mapBody(record.change.body))
    if (!ok(res)) return this.fail(record, res)
    const phoneId = record.change.ids[0]
    const id = res.json.voucher.id
    this.ids.set(phoneId, id)
    // Its fields start as the phone had them (what was typed last on the phone)
    const fields = voucherFields(this.voucherStates(record, phoneId)[1])
    if (!sameFields(fields, res.json.voucher.fields)) {
      const put = await this.send(record, 'PUT', `/api/vouchers/${id}`, { fields }, ':fields')
      if (!ok(put)) this.fail(record, put)
    }
  }

  async voucherUpdate(record, phoneId) {
    const id = this.draftOf(record, phoneId)
    if (id == null) return
    const [before, after] = this.voucherStates(record, phoneId)
    const server = stateOf(this.server, 'voucher', id)
    const { state, conflicts } = merge(before, after, server, VOUCHER_ATTRS)
    this.conflictsOn(record, 'voucher', id, phoneId, conflicts)
    if (sameState(state, server, VOUCHER_ATTRS)) return this.skip()
    const res = await this.send(record, 'PUT', `/api/vouchers/${id}`, this.voucherBody(state))
    if (!ok(res)) this.fail(record, res)
  }

  /** Units scanned on the phone join what the server's draft has (held by someone else or not: that is asked when it is issued). */
  async voucherAdd(record, phoneId) {
    const id = this.draftOf(record, phoneId)
    if (id == null) return
    const units = this.unitsOnServer(record, this.voucherUnits(record))
    if (units == null) return
    const missing = units.filter((e) => ![...this.server.voucherItems.values()].some((i) => i.voucher_id === id && i.equipment_id === e))
    if (!missing.length) return this.skip()
    const res = await this.send(record, 'POST', `/api/vouchers/${id}/items`, { equipment_ids: missing, move: true })
    if (!ok(res)) this.fail(record, res)
  }

  /** Taken off on the phone: the same equipment comes off the server's draft. */
  async voucherRemove(record, phoneId) {
    const id = this.draftOf(record, phoneId)
    if (id == null) return
    const [unit] = this.voucherUnits(record)
    const equipment = this.serverId(unit)
    const item = [...this.server.voucherItems.values()].find((i) => i.voucher_id === id && i.equipment_id === equipment)
    if (!item) return this.skip()
    const res = await this.send(record, 'DELETE', `/api/vouchers/${id}/items/${item.id}`)
    if (!ok(res)) this.fail(record, res)
  }

  /**
   * Issued as the phone issued it (who, when). A unit someone else got on the server meanwhile is
   * asked about, unit by unit: it moves to this recipient, or stays and comes off the voucher. The
   * prints go at the end.
   */
  async voucherIssue(record, phoneId) {
    const id = this.draftOf(record, phoneId)
    if (id == null) return
    const v = this.server.vouchers.get(id)
    const known = record.result.info?.held || []
    const own = [id, v.replaces_id].filter((x) => x != null)
    const items = [...this.server.voucherItems.values()].filter((i) => i.voucher_id === id).sort((a, b) => a.id - b.id)
    const keep = []
    let asked = false
    for (const item of items) {
      for (const c of openCustodies(this.server, item.equipment_id).filter((x) => x.voucher_id == null || !own.includes(x.voucher_id))) {
        const knew = known.some((h) => this.serverId(h.equipment_id) === item.equipment_id && ((!isTempId(h.id) && h.id === c.id) || (h.voucher_id != null && this.serverId(h.voucher_id) === c.voucher_id)))
        if (knew) continue
        const answerKey = `${phoneId}:${item.equipment_id}`
        const answer = this.heldAnswers.get(answerKey)
        if (answer === 'keep') keep.push(item)
        if (answer) continue
        asked = true
        if (this.asking.has(answerKey)) continue
        this.asking.add(answerKey)
        const holder = c.voucher_id != null ? this.server.vouchers.get(c.voucher_id) : null
        this.ask({
          kind: 'voucher_unit_held',
          type: 'voucher',
          id: phoneId,
          answerKey,
          record,
          label: this.label('equipment', item.equipment_id),
          show: { holder: c.holder, number: holder?.number ?? null, voucher: this.voucherLabel(phoneId), recipient: record.change.body.recipient || this.final.vouchers?.get(phoneId)?.recipient || '' },
        })
      }
    }
    if (asked) {
      this.waiting.add(this.voucherKey(phoneId))
      return this.defer(record)
    }
    for (const item of new Set(keep)) {
      const res = await this.send(record, 'DELETE', `/api/vouchers/${id}/items/${item.id}`, undefined, `:keep:${item.equipment_id}`)
      if (!ok(res)) this.fail(record, res)
    }
    const { recipient = null, copies = 1 } = record.change.body
    const res = await this.send(record, 'POST', `/api/vouchers/${id}/issue`, { recipient, move: true, copies: 0 })
    if (!ok(res)) return this.fail(record, res)
    this.server.vouchers.get(id).number = res.json.voucher.number
    if (Number(copies ?? 1) >= 1) this.prints.push({ record, phoneId, copies: Number(copies ?? 1) })
  }

  voucherPrint(record, phoneId) {
    this.prints.push({ record, phoneId, copies: Number(record.change.body.copies) })
  }

  /** Sent before by a sync that was cut off: the ids it gave, and the print it still owes. */
  voucherAgain(record, res) {
    const name = routeOf(record.change)[2]
    if ((name === 'voucherCreate' || name === 'voucherReplace') && res.json?.voucher) this.ids.set(record.change.ids[0], res.json.voucher.id)
    // Kept on the phone after the server issued it with its print (its answer came too late), or sent by the sync without one
    const copies = Number(record.change.body.copies ?? 1)
    if (name === 'voucherIssue' && !res.json?.print?.job && copies >= 1) this.prints.push({ record, phoneId: pathIds(record.change)[0], copies })
    // What the server had taken back before: its answer says how many it took back then
    if (name === 'voucherReturnAll') {
      const infos = record.result.info?.custodies || []
      const n = infos.length - Number(res.json?.returned ?? 0) - infos.filter((c) => this.saved.has(unitKey(record, c))).length
      if (n > 0) this.note(record, 'sync_returned_on_server', n)
    }
  }

  /** Every print asked for on the phone, once all vouchers have their numbers: the print station prints them in that order. */
  async sendPrints() {
    const vouchers = new Set()
    let station = null
    for (const { record, phoneId, copies } of this.prints) {
      const id = this.serverId(phoneId)
      if (!this.exists('voucher', id) || this.server.vouchers.get(id).status === 'draft') continue
      const res = await this.send(record, 'POST', `/api/vouchers/${id}/print`, { copies }, ':print', { emulate: false })
      if (!ok(res)) {
        this.fail(record, res)
        continue
      }
      vouchers.add(id)
      station = res.json.print?.station ?? station
    }
    if (vouchers.size) this.report.prints = { n: vouchers.size, online: !!station?.online }
  }

  /** A custody the phone ended that is still open on the server (the server did not take it back or hand it to someone else). */
  stillOpen(custody) {
    const equipment = this.serverId(custody.equipment_id)
    return openCustodies(this.server, equipment).find((c) => (!isTempId(custody.id) && c.id === custody.id) || (custody.voucher_id != null && c.voucher_id != null && this.serverId(custody.voucher_id) === c.voucher_id)) ?? null
  }

  /** Left as the server has it: listed after the sync. */
  note(record, reason, n = 1) {
    this.report.notes.push({ id: record.change.id, effect: record.result.effect, reason, n })
  }

  /** Taken back on the phone: only what the server still has out to the same holder (by its serial: the phone's scan). */
  async voucherTakeBack(record, path) {
    const [custody] = record.result.info?.custodies || []
    const open = custody && this.stillOpen(custody)
    const serial = open && this.server.equipment.get(open.equipment_id)?.serial_number
    if (!serial) {
      this.note(record, 'sync_returned_on_server')
      return this.skip()
    }
    const res = await this.send(record, 'POST', path(open), { code: serial })
    if (!ok(res)) this.fail(record, res)
  }

  voucherReturn(record) {
    return this.voucherTakeBack(record, (c) => `/api/vouchers/${c.voucher_id}/return`)
  }

  voucherReturnAny(record) {
    return this.voucherTakeBack(record, () => '/api/vouchers/return')
  }

  /** Everything it had out, of what the server still has out on it. */
  async voucherReturnAll(record, phoneId) {
    const id = this.serverId(phoneId)
    const infos = record.result.info?.custodies || []
    // Taken back one by one by a sync that was cut off: not "returned on the server"
    const ours = infos.filter((c) => this.saved.has(unitKey(record, c)))
    const still = infos.map((c) => !ours.includes(c) && this.stillOpen(c)).filter(Boolean)
    const gone = infos.length - ours.length - still.length
    if (gone > 0) this.note(record, 'sync_returned_on_server', gone)
    if (!still.length) return this.skip()
    const open = id != null && this.exists('voucher', id) ? [...this.server.custodies.values()].filter((c) => c.voucher_id === id && c.returned_at == null) : []
    if (open.length && open.every((c) => still.includes(c))) {
      const res = await this.send(record, 'POST', `/api/vouchers/${id}/return-all`, {})
      if (!ok(res)) this.fail(record, res)
      return
    }
    // More is out on the server than the phone knew of: only what the phone took back
    for (const info of infos) {
      const c = !ours.includes(info) && this.stillOpen(info)
      const serial = c && this.server.equipment.get(c.equipment_id)?.serial_number
      if (!serial) continue
      const res = await this.send(record, 'POST', `/api/vouchers/${c.voucher_id}/return`, { code: serial }, '', { key: unitKey(record, info) })
      if (!ok(res)) this.fail(record, res)
    }
  }

  /** Deleted on the phone; asked about when someone changed it on the server meanwhile. */
  async voucherDelete(record, phoneId) {
    const id = this.serverId(phoneId)
    if (!this.exists('voucher', id)) return this.skip()
    const path = `/api/vouchers/${id}`
    if (!isTempId(phoneId) && this.changedOnServer('voucher', id)) return this.ask({ kind: 'changed_deleted', type: 'voucher', paths: [path], record, label: this.voucherLabel(phoneId), show: { type: 'voucher' } })
    const res = await this.send(record, 'DELETE', path)
    if (!ok(res)) this.fail(record, res)
  }

  /**
   * A correction: the server makes the draft with what it still has out. The voucher deleted on the
   * server meanwhile: asked about (the phone's draft becomes a voucher of its own, or not).
   */
  async voucherReplace(record, phoneId) {
    const draft = record.change.ids[0]
    const id = this.serverId(phoneId)
    if (!this.exists('voucher', id)) {
      if (!this.final.vouchers?.has(draft)) return this.skip()
      const key = this.voucherKey(draft)
      this.waiting.add(key)
      return this.ask({ kind: 'voucher_deleted', type: 'voucher', id: draft, record, state: this.voucherStates(record, draft)[1], label: this.voucherLabel(phoneId), show: { replaces: true, phoneIssued: this.final.vouchers.get(draft).status !== 'draft' } })
    }
    const res = await this.send(record, 'POST', `/api/vouchers/${id}/replace`, {})
    if (!ok(res)) return this.fail(record, res)
    this.ids.set(draft, res.json.voucher.id)
  }

  /** The phone's draft, deleted or issued on the server meanwhile: made again as a voucher of its own, or left out. */
  async resolveVoucher(conflict, answer) {
    const { id: phoneId, record, state } = conflict
    const key = this.voucherKey(phoneId)
    this.waiting.delete(key)
    if (answer.choice !== (conflict.kind === 'voucher_deleted' ? 'restore' : 'separate')) {
      this.dropped.add(key)
      this.report.dropped.push({ id: record.change.id, effect: record.result.effect, reason: 'sync_dropped_by_choice' })
      return
    }
    const restore = this.restoreKey('voucher', phoneId)
    const made = await this.send(record, 'POST', '/api/vouchers', { recipient: state.recipient ?? null }, '', { key: restore })
    if (!ok(made)) {
      this.dropped.add(key)
      return this.fail(record, made)
    }
    const id = made.json.voucher.id
    this.ids.set(phoneId, id)
    const put = await this.send(record, 'PUT', `/api/vouchers/${id}`, this.voucherBody(state), '', { key: `${restore}:fields` })
    if (!ok(put)) this.fail(record, put)
    const units = state.items.map((e) => this.serverId(e)).filter((e) => this.exists('equipment', e))
    if (units.length) {
      const add = await this.send(record, 'POST', `/api/vouchers/${id}/items`, { equipment_ids: units, move: true }, '', { key: `${restore}:items` })
      if (!ok(add)) this.fail(record, add)
    }
  }

  /* --- The answers */

  async resolve(conflicts, answers) {
    // Values: one edit per item, with every value the person chose from the phone
    const picked = new Map()
    for (const conflict of conflicts) {
      const answer = answers[conflict.question.id] || {}
      const { kind, type, record } = conflict
      if (kind === 'field') {
        if (answer.choice !== 'phone') continue
        const key = keyOf(type, conflict.id)
        if (!picked.has(key)) picked.set(key, { type, id: conflict.id, record, values: [] })
        picked.get(key).values.push(conflict)
      } else if (kind === 'photo') {
        if (answer.choice === 'phone') await this.sendPhoto(record, conflict.id)
      } else if (kind === 'changed_deleted') {
        if (answer.choice !== 'delete') continue
        for (const path of conflict.paths || conflict.ids.map((id) => `/api/equipment/${id}`)) {
          const res = await this.send(record, 'DELETE', path, conflict.paths ? undefined : this.deleteBody(record), conflict.paths ? `:${path}` : `:${path.split('/').pop()}`)
          if (!ok(res)) this.fail(record, res)
        }
      } else if (kind.endsWith('_taken')) {
        await this.resolveTaken(conflict, answer)
      } else if (kind === 'voucher_unit_held') {
        this.heldAnswers.set(conflict.answerKey, answer.choice === 'keep' ? 'keep' : 'move')
        this.waiting.delete(depKey('voucher', conflict.id))
      } else if (kind === 'voucher_deleted' || kind === 'voucher_issued_both') {
        await this.resolveVoucher(conflict, answer)
      } else if (kind.endsWith('_deleted')) {
        await this.resolveDeleted(conflict, answer)
      }
    }
    for (const { type, id, record, values } of picked.values()) {
      if (!this.exists(type, id)) continue
      const server = stateOf(this.server, type, id)
      const state = { ...server, fields: server.fields?.map((f) => ({ ...f })) }
      const phoneFields = this.last.get(keyOf(type, id))?.fields || []
      for (const conflict of values) setValue(state, conflict.attr, conflict.phone, phoneFields)
      const res = await this.send(record, 'PUT', this.pathOf(type, id), this.bodyOf(type, state, server), ':chosen')
      if (!ok(res)) this.fail(record, res)
    }
  }

  /** What the phone added exists on the server: one with the other, another number or name, or not added. */
  async resolveTaken(conflict, answer) {
    const { record, phoneId, type } = conflict
    this.waiting.delete(`t:${phoneId}`)
    if (answer.choice === 'merge' && conflict.owner != null) {
      this.ids.set(phoneId, conflict.owner)
      if (type === 'equipment') await this.fillIn(record, phoneId, conflict.owner)
      return
    }
    if (answer.choice === 'rename' && String(answer.value ?? '').trim()) {
      const field = { equipment: 'serial_number', box: 'number', group: 'name' }[type]
      // The server kept nothing of the refused request: the same key goes again
      record.change = { ...record.change, body: { ...record.change.body, [field]: String(answer.value).trim() } }
      if (type === 'equipment') return this.createEquipment(record)
      return type === 'box' ? this.createBox(record) : this.createGroup(record)
    }
    this.dropped.add(`t:${phoneId}`)
    this.report.dropped.push({ id: record.change.id, effect: record.result.effect, reason: 'sync_dropped_by_choice' })
  }

  /** Joined with the existing equipment: what it has stays, what only the phone had is added. */
  async fillIn(record, phoneId, id) {
    const server = stateOf(this.server, 'equipment', id)
    const phone = record.after.get(keyOf('equipment', phoneId))
    if (!server || !phone) return
    const state = { ...server, fields: server.fields.map((f) => ({ ...f })) }
    for (const attr of ['name', 'row_no', 'category']) if (state[attr] == null && phone[attr] != null) state[attr] = phone[attr]
    for (const field of phone.fields) if (fieldValue(state, field.key) === ABSENT) state.fields.push({ ...field })
    if (sameState(state, server, EQUIPMENT_ATTRS)) return
    const res = await this.send(record, 'PUT', `/api/equipment/${id}`, equipmentBody(state), ':merge')
    if (!ok(res)) this.fail(record, res)
  }

  /**
   * The key of bringing this back: the same whichever change asks about it, so a sync of this copy
   * that starts again after a cut does not bring it back twice.
   */
  restoreKey(type, id, anew = this.anew.has(keyOf(type, id))) {
    return `restore:${this.copy}:${type}:${id}${anew ? `:${this.startedAt}` : ''}`
  }

  /**
   * Brought back by a sync of this copy that was cut off: brought back the same way (the server
   * answers with what it made then), and not asked about again. Deleted again on the server
   * since: asked about again, and made anew.
   */
  async restoredBefore(conflicts) {
    const restorable = (c) => (c.kind === `${c.type}_deleted` && c.type !== 'equipment') || c.kind === 'voucher_issued_both'
    const keys = conflicts.filter(restorable).map((c) => this.restoreKey(c.type, c.id))
    if (!keys.length) return conflicts
    const res = await call('POST', '/api/offline/done', { token: this.token, body: { keys } })
    if (!ok(res)) throw new SyncStopped('sync_server_error', errorOf(res))
    const done = new Set(res.json.done)
    const left = []
    for (const conflict of conflicts) {
      const key = restorable(conflict) && this.restoreKey(conflict.type, conflict.id)
      if (key && done.has(key)) {
        const before = await call('POST', '/api/offline/done', { token: this.token, headers: { 'X-Offline-Change': key } })
        const made = before.json?.row?.id ?? before.json?.voucher?.id ?? before.json?.id
        if (ok(before) && before.replayed && this.exists(conflict.type, made)) {
          if (conflict.type === 'voucher') await this.resolveVoucher(conflict, { choice: conflict.kind === 'voucher_deleted' ? 'restore' : 'separate' })
          else await this.resolveDeleted(conflict, { choice: 'restore' })
          continue
        }
        this.anew.add(keyOf(conflict.type, conflict.id))
      }
      left.push(conflict)
    }
    return left
  }

  /** Changed on the phone, deleted on the server: brought back (as the phone has it), or left deleted. */
  async resolveDeleted(conflict, answer) {
    const { type, id, record } = conflict
    const key = keyOf(type, id)
    this.waiting.delete(key)
    if (answer.choice !== 'restore') {
      this.dropped.add(key)
      return
    }
    if (SCAN_MAPS[type]) {
      if (!(await this.restoreScan(type, id, record))) this.dropped.add(key)
      return
    }
    if (type === 'equipment') {
      const res = await this.send(record, 'POST', `/api/equipment/${id}/restore`, {}, ':restore')
      if (!ok(res)) {
        this.dropped.add(key)
        this.fail(record, res)
      }
      this.stale = true
      return
    }
    // A box or group is made again, as the phone last had it
    const last = this.last.get(key) || stateOf(this.base, type, id)
    const body = type === 'box' ? boxState(last) : groupState(last)
    const res = await this.send(record, 'POST', type === 'box' ? '/api/boxes' : '/api/groups', body, '', { key: this.restoreKey(type, id) })
    if (!ok(res)) {
      this.dropped.add(key)
      return this.fail(record, res)
    }
    this.ids.set(id, res.json.id)
    if (type === 'group') {
      // Its members on the phone join it again
      const members = [...this.final.equipment.values()].filter((e) => e.group_id === id && e.parent_id == null).map((e) => this.serverId(e.id)).filter((x) => x != null)
      const ids = members.filter((x) => this.exists('equipment', x))
      if (ids.length) {
        const sent = await this.send(record, 'POST', '/api/groups/assign', { ids, group_id: res.json.id }, '', { key: `${this.restoreKey(type, id)}:members` })
        if (!ok(sent)) this.fail(record, sent)
      }
    }
  }
}
