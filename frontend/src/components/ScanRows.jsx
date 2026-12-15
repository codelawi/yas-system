import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Input, Modal, Segmented, Typography } from 'antd'
import {
  ApartmentOutlined,
  CameraOutlined,
  CheckCircleFilled,
  CheckOutlined,
  ExclamationCircleFilled,
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  ScanOutlined,
  UnlockOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import { useLang } from '../i18n'
import { cellText } from '../scanDocExport'
import { isInserted, isNameLabel } from '../offlineData'
import { Popconfirm } from './sheets'

/*
 * A scan document's rows on a phone: a card for each main row in place of the wide table, and a
 * sheet for one row, where its cells are edited and its accessories added one after the other.
 */

/** Names offered for a new accessory. */
const MAX_NAMES = 12
/** Accessories named on a card; the rest are counted. */
const CARD_ACCESSORIES = 3

export const newColumnKey = () => `c_${Math.random().toString(36).slice(2, 10)}`

/** The columns filled by hand. */
const typedColumns = (doc) => doc.columns.filter((c) => !['no', 'code', 'scanned_at'].includes(c.key))
const nameColumn = (doc) => typedColumns(doc).find((c) => isNameLabel(c.label))
const nameOf = (doc, row) => {
  const column = nameColumn(doc)
  return (column && String(row.cells?.[column.key] ?? '').trim()) || ''
}

/** A text box that saves when it loses focus (only if the text changed). */
export function CellInput({ value, onSave, multiline, variant = 'borderless', ...rest }) {
  const [text, setText] = useState(value ?? '')
  // While typing, a change from another device does not replace the text; the last save wins
  const focused = useRef(false)
  const dirty = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(value ?? '')
  }, [value])

  const commit = async () => {
    focused.current = false
    if (!dirty.current || text === (value ?? '')) {
      dirty.current = false
      setText(value ?? '')
      return
    }
    dirty.current = false
    const ok = await onSave(text)
    if (!ok) setText(value ?? '')
  }

  const props = {
    value: text,
    onChange: (e) => {
      dirty.current = true
      setText(e.target.value)
    },
    onFocus: () => {
      focused.current = true
    },
    onBlur: commit,
    variant,
    ...rest,
  }
  return multiline ? <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} {...props} /> : <Input {...props} onPressEnter={(e) => e.target.blur()} />
}

/** "Its equipment was deleted, on …", for a row still in its document. */
const deletedText = (t, row) => t('scan_row_deleted_at', { at: `\u2066${dayjs(row.equipment_deleted_at).format('YYYY-MM-DD HH:mm')}\u2069` })

/** The mark of a row put in the system as equipment; a link to the equipment when it is known. */
export function InsertedMark({ row }) {
  const { t } = useLang()
  if (row.equipment_deleted_at && !isInserted(row))
    return (
      <span title={deletedText(t, row)} className="scan-doc-inserted is-deleted">
        <ExclamationCircleFilled />
      </span>
    )
  if (row.equipment_id)
    return (
      <Link to={`/equipment/${row.equipment_id}`} title={t('row_inserted')} className="scan-doc-inserted">
        <CheckCircleFilled />
      </Link>
    )
  if (!row.marked_inserted) return null
  return (
    <span title={t('row_marked')} className="scan-doc-inserted">
      <CheckCircleFilled />
    </span>
  )
}

/* ---------- The cards */

/** `shown`: the rows as nestRows orders them. `selected`: a Set of ids while choosing rows, or null. */
export function ScanRowCards({ doc, shown, selected, onToggle, onOpen, canEdit, className }) {
  const { t } = useLang()
  const cards = []
  for (const row of shown) {
    if (row.child) cards[cards.length - 1].children.push(row)
    else cards.push({ row, children: [] })
  }
  const name = nameColumn(doc)
  const others = typedColumns(doc).filter((c) => c !== name)

  return (
    <div className="scan-cards">
      {cards.map(({ row, children }) => {
        const title = nameOf(doc, row)
        const cells = others.map((c) => ({ label: c.label, value: String(row.cells?.[c.key] ?? '').trim() })).filter((c) => c.value)
        const on = selected?.has(row.id)
        const rest = children.length - CARD_ACCESSORIES
        return (
          <div key={row.id} data-row-key={row.id} className={`scan-card ${on ? 'is-selected' : ''} ${className?.(row) || ''}`}>
            <button type="button" className="scan-card-main" disabled={!!selected && !row.code} aria-pressed={selected ? !!on : undefined} onClick={() => (selected ? onToggle(row.id) : onOpen(row, 'data'))}>
              {selected ? <span className={`phone-row-check${on ? ' is-on' : ''}`}>{on && <CheckOutlined />}</span> : <span className="scan-card-no">{row.no}</span>}
              <span className="scan-card-body">
                <span className="scan-card-code" dir="ltr">
                  {row.code || '—'}
                </span>
                {title && <span className="scan-card-name">{title}</span>}
                {row.equipment_deleted_at && !isInserted(row) && <span className="scan-card-deleted">{deletedText(t, row)}</span>}
                {cells.length > 0 && <span className="scan-card-cells">{cells.map((c) => `${c.label}: ${c.value}`).join(' · ')}</span>}
              </span>
              {isInserted(row) && <CheckCircleFilled className="scan-card-inserted" aria-label={t('row_inserted')} />}
            </button>
            {!selected && (canEdit || children.length > 0) && (
              <button type="button" className="scan-card-accessories" onClick={() => onOpen(row, 'accessories')}>
                <ApartmentOutlined />
                <span className="scan-card-accessory-names">
                  {children.length === 0
                    ? t('add_accessory')
                    : children.slice(0, CARD_ACCESSORIES).map((c) => (
                        <span key={c.id} data-row-key={c.id}>
                          <bdi>{nameOf(doc, c) || c.code || '—'}</bdi>
                        </span>
                      ))}
                  {rest > 0 && <span>+{rest}</span>}
                </span>
                {canEdit ? <PlusOutlined /> : null}
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

/* ---------- One row's sheet */

/** A row's cells, one under the other, saved as each is left. */
function RowFields({ doc, row, canEdit, onSave, onScan }) {
  const { t } = useLang()
  const code = doc.columns.find((c) => c.key === 'code')
  const columns = canEdit ? typedColumns(doc) : typedColumns(doc).filter((c) => cellText(c, row))
  return (
    <div className="scan-fields">
      <div className="scan-field">
        <span>{code?.label}</span>
        {canEdit ? (
          <div className="scan-field-code">
            <CellInput variant="outlined" size="large" dir="ltr" aria-label={code?.label} value={row.code} onSave={(value) => onSave(row, { code: value })} />
            <Button size="large" icon={<CameraOutlined />} aria-label={t('scan_row_code')} onClick={() => onScan({ replace: row })} />
          </div>
        ) : (
          <b dir="ltr">{row.code || '—'}</b>
        )}
      </div>
      {columns.map((c) => (
        <div key={c.key} className="scan-field">
          <span>{c.label}</span>
          {canEdit ? <CellInput variant="outlined" size="large" multiline aria-label={c.label} value={row.cells?.[c.key]} onSave={(value) => onSave(row, { cells: { [c.key]: value } })} /> : <b>{cellText(c, row)}</b>}
        </div>
      ))}
    </div>
  )
}

/** "Add a field": a new column of the document's table, so every row gets the field. */
function AddField({ onAdd }) {
  const { t } = useLang()
  const [label, setLabel] = useState(null)
  const [saving, setSaving] = useState(false)
  if (label === null)
    return (
      <Button type="dashed" block icon={<PlusOutlined />} onClick={() => setLabel('')}>
        {t('scan_add_field')}
      </Button>
    )
  const add = async () => {
    if (!label.trim()) return
    setSaving(true)
    const ok = await onAdd(label.trim())
    setSaving(false)
    if (ok) setLabel(null)
  }
  return (
    <div className="scan-add-field">
      <div className="scan-field-code">
        <Input autoFocus size="large" maxLength={100} placeholder={t('scan_field_name')} value={label} onChange={(e) => setLabel(e.target.value)} onPressEnter={add} />
        <Button size="large" type="primary" loading={saving} disabled={!label.trim()} onClick={add}>
          {t('add')}
        </Button>
      </div>
      <Typography.Text type="secondary">{t('scan_add_field_help')}</Typography.Text>
    </div>
  )
}

/** The names already used in the document, accessories' first, the most used first. */
function usedNames(doc, shown, typed) {
  const counts = new Map()
  for (const row of shown) {
    const name = row.child && nameOf(doc, row)
    if (name) counts.set(name, (counts.get(name) || 0) + 1)
  }
  const part = typed.trim().toLowerCase()
  return [...counts.entries()]
    .filter(([name]) => name.toLowerCase() !== part && name.toLowerCase().includes(part))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_NAMES)
    .map(([name]) => name)
}

/**
 * Adding accessories: a name (typed, or one used before), then the serial number typed or read by
 * the camera. The camera stays open: every number read is one more accessory with that name.
 */
function NewAccessory({ doc, shown, draft, setDraft, onAdd, onScan }) {
  const { t } = useLang()
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const nameInput = useRef(null)
  const codeInput = useRef(null)
  const column = nameColumn(doc)
  const others = typedColumns(doc).filter((c) => c !== column)
  const names = usedNames(doc, shown, draft.name)
  const set = (change) => setDraft((d) => ({ ...d, ...change }))
  const filled = draft.name.trim() || draft.code.trim() || Object.values(draft.cells).some((v) => v.trim())

  const add = async () => {
    if (!filled || saving) return
    setSaving(true)
    const ok = await onAdd(draft)
    setSaving(false)
    if (!ok) return
    setDraft(emptyDraft())
    nameInput.current?.focus()
  }

  return (
    <div className="scan-new">
      <div className="scan-field">
        <span>{column?.label || t('scan_name_field')}</span>
        <Input ref={nameInput} size="large" allowClear enterKeyHint="next" aria-label={column?.label || t('scan_name_field')} placeholder={t('scan_accessory_name_hint')} value={draft.name} onChange={(e) => set({ name: e.target.value })} onPressEnter={() => codeInput.current?.focus()} />
        {names.length > 0 && (
          <div className="scan-names">
            {names.map((name) => (
              <button key={name} type="button" onClick={() => set({ name })}>
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="scan-field">
        <span>{t('serial_number')}</span>
        <Input ref={codeInput} size="large" allowClear dir="ltr" enterKeyHint="done" aria-label={t('serial_number')} value={draft.code} onChange={(e) => set({ code: e.target.value })} onPressEnter={add} />
      </div>
      {others.length > 0 && (
        <button type="button" className={`scan-more${more ? ' is-open' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}>
          {t('scan_other_fields')} <DownOutlined />
        </button>
      )}
      {more &&
        others.map((c) => (
          <div key={c.key} className="scan-field">
            <span>{c.label}</span>
            <Input size="large" aria-label={c.label} value={draft.cells[c.key] || ''} onChange={(e) => set({ cells: { ...draft.cells, [c.key]: e.target.value } })} />
          </div>
        ))}
      <div className="scan-new-actions">
        <Button size="large" type={filled ? 'default' : 'primary'} icon={<ScanOutlined />} disabled={!!draft.code.trim()} onClick={() => onScan({ draft })}>
          {t('scan_numbers')}
        </Button>
        <Button size="large" type="primary" icon={<PlusOutlined />} loading={saving} disabled={!filled} onClick={add}>
          {t('add')}
        </Button>
      </div>
      <Typography.Text type="secondary" className="scan-new-help">
        {t(draft.name.trim() ? 'scan_numbers_named_help' : 'scan_numbers_help', { name: draft.name.trim() })}
      </Typography.Text>
    </div>
  )
}

const emptyDraft = () => ({ name: '', code: '', cells: {} })

/** An accessory in the list: a line, opened to edit its cells. */
function AccessoryItem({ doc, row, open, onToggle, canEdit, onSave, onScan, onRemove }) {
  const { t } = useLang()
  const name = nameOf(doc, row)
  return (
    <div className={`scan-accessory${open ? ' is-open' : ''}`} data-accessory={row.id}>
      <button type="button" className="scan-accessory-head" aria-expanded={open} onClick={onToggle}>
        <span className="scan-card-no">{row.no}</span>
        <span className="scan-card-body">
          {name && <span className="scan-card-name">{name}</span>}
          {(row.code || !name) && (
            <span className="scan-card-code" dir="ltr">
              {row.code || '—'}
            </span>
          )}
        </span>
        <DownOutlined className="scan-accessory-arrow" />
      </button>
      {open && (
        <>
          <RowFields doc={doc} row={row} canEdit={canEdit} onSave={onSave} onScan={onScan} />
          {canEdit && (
            <Popconfirm title={t('delete_accessory_row_confirm')} okText={t('delete')} okButtonProps={{ danger: true }} cancelText={t('cancel')} onConfirm={() => onRemove(row)}>
              <Button danger type="text" block icon={<DeleteOutlined />}>
                {t('delete')}
              </Button>
            </Popconfirm>
          )}
        </>
      )}
    </div>
  )
}

/**
 * One main row from the bottom of the screen: its cells, and its accessories. It steps aside while
 * the camera is open (`scanning`) and keeps what was typed.
 * onAdd(row, draft) and onScan(row, target) are the page's: target is { draft } for new
 * accessories, or { replace: row } for one row's number.
 */
export function ScanRowSheet({ doc, shown, rowId, tab, onTab, onClose, scanning, canEdit, onUnlock, onSave, onAdd, onScan, onRemove, onAddColumn }) {
  const { t } = useLang()
  const [draft, setDraft] = useState(emptyDraft)
  const [openId, setOpenId] = useState(null)
  // The last row stays drawn while the sheet slides away
  const last = useRef(null)
  const current = shown.find((r) => r.id === rowId)
  if (current) last.current = current
  const row = current || last.current
  const children = row ? shown.filter((r) => r.child && r.parent_id === row.id) : []

  useEffect(() => {
    setDraft(emptyDraft())
    setOpenId(null)
  }, [rowId])

  // Back from the camera with new accessories: ready for the next name
  const before = useRef(null)
  const count = children.length
  useEffect(() => {
    if (scanning) before.current ??= count
    else if (before.current !== null) {
      if (count > before.current) setDraft(emptyDraft())
      before.current = null
    }
  }, [scanning, count])

  return (
    <Modal
      open={!!current && !scanning}
      onCancel={onClose}
      footer={null}
      className="scan-row-sheet"
      title={
        row && (
          <>
            {t('scan_row_title', { n: row.no })} {row.code && <bdi className="scan-row-sheet-code">{row.code}</bdi>}
          </>
        )
      }
    >
      {row && (
        <>
          <Segmented
            block
            size="large"
            value={tab}
            onChange={onTab}
            options={[
              { value: 'accessories', label: `${t('accessories')} (${children.length})` },
              { value: 'data', label: t('scan_row_data') },
            ]}
          />
          {!canEdit && (
            <Button block icon={<UnlockOutlined />} onClick={onUnlock}>
              {t('unlock_to_edit')}
            </Button>
          )}
          {tab === 'data' ? (
            <>
              {row.equipment_deleted_at && !isInserted(row) && <div className="scan-card-deleted">{deletedText(t, row)}</div>}
              {isInserted(row) && (
                <div className="scan-row-inserted">
                  <CheckCircleFilled /> {row.equipment_id ? <Link to={`/equipment/${row.equipment_id}`}>{t('scan_open_equipment')}</Link> : t('row_marked')}
                </div>
              )}
              <RowFields key={row.id} doc={doc} row={row} canEdit={canEdit} onSave={onSave} onScan={(target) => onScan(row, target)} />
              {canEdit && (
                <>
                  <AddField onAdd={onAddColumn} />
                  <Popconfirm
                    title={row.accessories ? t('delete_row_accessories_confirm', { n: row.accessories }) : t('delete_row_confirm')}
                    okText={t('delete')}
                    okButtonProps={{ danger: true }}
                    cancelText={t('cancel')}
                    onConfirm={() => {
                      onClose()
                      onRemove(row)
                    }}
                  >
                    <Button danger type="text" block icon={<DeleteOutlined />}>
                      {t('delete_row')}
                    </Button>
                  </Popconfirm>
                </>
              )}
            </>
          ) : (
            <>
              {canEdit && <NewAccessory doc={doc} shown={shown} draft={draft} setDraft={setDraft} onAdd={(d) => onAdd(row, d)} onScan={(target) => onScan(row, target)} />}
              {/* The last added is at the top, under the fields */}
              {[...children].reverse().map((child) => (
                <AccessoryItem
                  key={child.id}
                  doc={doc}
                  row={child}
                  open={openId === child.id}
                  onToggle={() => setOpenId(openId === child.id ? null : child.id)}
                  canEdit={canEdit}
                  onSave={onSave}
                  onScan={(target) => onScan(row, target)}
                  onRemove={onRemove}
                />
              ))}
              {canEdit && <AddField onAdd={onAddColumn} />}
            </>
          )}
        </>
      )}
    </Modal>
  )
}

/** The columns with a name column, added after the scanned text when there is none yet. */
export function withNameColumn(doc, label) {
  const column = nameColumn(doc)
  if (column) return { columns: doc.columns, key: column.key, added: false }
  const key = newColumnKey()
  const at = doc.columns.findIndex((c) => c.key === 'code') + 1
  return { columns: [...doc.columns.slice(0, at), { key, label }, ...doc.columns.slice(at)], key, added: true }
}
