import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { Alert, App, Button, Card, Checkbox, Result, Segmented, Space, Spin, Table, Tag, Typography } from 'antd'
import { ApartmentOutlined, DatabaseOutlined, ExclamationCircleFilled, FileTextOutlined } from '@ant-design/icons'
import api, { errorKey } from '../api'
import { useLang } from '../i18n'
import { useAuth } from '../auth'
import GroupSelect from '../components/GroupSelect'
import { nameText } from '../names'
import { Select } from '../components/sheets'

const STATUS = {
  new: { color: 'green', label: 'st_new' },
  existing: { color: 'orange', label: 'st_exists' },
  inserted: { color: 'blue', label: 'st_inserted' },
  // Marked as inserted by hand, with no equipment holding its number
  marked: { color: 'blue', label: 'st_marked' },
  // Its equipment was deleted since, and the row stayed in the document: shown apart (DeletedRows)
  deleted: { color: 'red', label: 'st_deleted' },
}

/** Kept left to right inside Arabic text, or the date and the time change places. */
const formatTime = (value) => `\u2066${dayjs(value).format('YYYY-MM-DD HH:mm')}\u2069`

/** New rows are added; rows the system already has are skipped until overwrite is chosen. */
const defaultAction = (item) => (item.status === 'new' ? 'create' : 'skip')

/** A few fields on one line: "key: value · key: value". */
const summary = (fields) =>
  (fields || [])
    .slice(0, 3)
    .map((f) => `${f.key}: ${String(f.value).split('\n')[0]}`)
    .join(' · ')

/**
 * Rows whose equipment was deleted while they stayed in the document: when each was inserted and
 * deleted, and what to do with it. Nothing is done unless chosen.
 */
function DeletedRows({ items, actions, onAction, onAll }) {
  const { t } = useLang()
  const choices = [
    { value: 'skip', label: t('ac_skip') },
    { value: 'create', label: t('scan_reinsert') },
    { value: 'delete_row', label: t('scan_delete_row') },
  ]
  const same = items.every((item) => actions[item.row_id] === actions[items[0].row_id]) ? actions[items[0].row_id] : undefined
  return (
    <Card className="scan-deleted" size="small">
      <Typography.Title level={5}>
        <ExclamationCircleFilled /> {t('scan_deleted_title', { n: items.length })}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('scan_deleted_help')}</Typography.Paragraph>
      {items.length > 1 && (
        <div className="scan-deleted-row is-all">
          <b>{t('scan_deleted_all')}</b>
          <Segmented value={same ?? null} onChange={onAll} options={choices} />
        </div>
      )}
      {items.map((item) => (
        <div key={item.row_id} className={`scan-deleted-row is-${actions[item.row_id]}`}>
          <div>
            <b>
              {item.no}. <bdi className="serial">{item.serial}</bdi>
            </b>{' '}
            {item.name}
            <Typography.Text type="secondary" className="scan-deleted-times">
              {item.deleted.inserted_at && t('scan_inserted_at', { at: formatTime(item.deleted.inserted_at) })}
              {' · '}
              {t(item.deleted.deleted_by ? 'scan_deleted_at_by' : 'scan_deleted_at', { at: formatTime(item.deleted.deleted_at), name: item.deleted.deleted_by })}
            </Typography.Text>
          </div>
          <Segmented value={actions[item.row_id]} onChange={(action) => onAction(item.row_id, action)} options={choices} />
        </div>
      ))}
    </Card>
  )
}

/**
 * «إدراج كمعدات»: the review before a scan document's rows go in the system as equipment, as for a
 * Word import: new rows, rows whose serial number exists (overwrite or skip), rows inserted before,
 * and rows whose equipment was deleted since.
 */
export default function ScanToEquipmentPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t } = useLang()
  const { requirePin } = useAuth()
  const { message, modal } = App.useApp()
  const [preview, setPreview] = useState(null)
  const [state, setState] = useState('loading')
  const [actions, setActions] = useState({})
  const [groupId, setGroupId] = useState(null)
  // A group named after the document (made if it does not exist), in place of the chosen one
  const [titleGroup, setTitleGroup] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    ;(async () => {
      if (!(await requirePin())) return live && setState('locked')
      try {
        const { data } = await api.get(`/scan-documents/${id}/equipment`)
        if (!live) return
        setPreview(data)
        setActions(Object.fromEntries(data.items.map((item) => [item.row_id, defaultAction(item)])))
        setState('ok')
      } catch (e) {
        if (live) setState(e?.response?.status === 404 ? 'missing' : 'error')
      }
    })()
    return () => {
      live = false
    }
  }, [id, requirePin])

  const chosen = useMemo(() => Object.values(actions).filter((a) => a !== 'skip' && a !== 'delete_row').length, [actions])
  const removed = useMemo(() => Object.values(actions).filter((a) => a === 'delete_row').length, [actions])
  const back = `/scan-documents/${id}`

  if (state === 'loading') return <Spin size="large" className="page-spin" />
  if (state !== 'ok')
    return (
      <Result
        status={state === 'missing' ? '404' : 'warning'}
        title={t(state === 'missing' ? 'to_equipment_missing' : state === 'locked' ? 'import_need_pin' : 'error')}
        extra={<Link to={back}>{t('back')}</Link>}
      />
    )

  const setAll = (from, action) => setActions((a) => Object.fromEntries(preview.items.map((item) => [item.row_id, from.includes(item.status) ? action : a[item.row_id]])))
  const hasExisting = preview.items.some((item) => item.equipment)

  const deletedItems = preview.items.filter((item) => item.status === 'deleted')
  const counts = Object.keys(STATUS).map((status) => [status, preview.items.filter((item) => item.status === status).length])

  const save = async () => {
    if (!(await requirePin())) return
    if (
      removed &&
      !(await modal.confirm({
        title: t('scan_delete_rows_confirm', { n: removed }),
        content: t('scan_delete_rows_help'),
        okText: t('delete'),
        okButtonProps: { danger: true },
        cancelText: t('cancel'),
      }))
    )
      return
    setSaving(true)
    try {
      const items = preview.items.map((item) => ({ row_id: item.row_id, action: actions[item.row_id] }))
      const { data } = await api.post(`/scan-documents/${id}/equipment`, titleGroup ? { group_from_title: true, items } : { group_id: groupId, items })
      modal.success({
        title: t('to_equipment'),
        content: [
          t('import_result', data),
          data.rows_deleted ? t('scan_rows_deleted_n', { n: data.rows_deleted }) : null,
          data.accessories ? t('import_result_accessories', { n: data.accessories }) : null,
          data.group ? t('to_equipment_in_group', { name: data.group.name }) : null,
        ]
          .filter(Boolean)
          .join(' '),
        okText: t('back'),
        onOk: () => navigate(back),
      })
    } catch (e) {
      message.error(t(errorKey(e) || 'error'))
    } finally {
      setSaving(false)
    }
  }

  const columns = [
    { key: 'no', title: t('row_no'), dataIndex: 'no', width: 56, align: 'center' },
    {
      key: 'serial',
      title: t('serial_number'),
      render: (_, item) => (
        <div>
          <Typography.Text strong className="serial">
            {item.serial}
          </Typography.Text>
          {item.name && <div>{item.name}</div>}
        </div>
      ),
    },
    {
      key: 'data',
      title: t('new_data'),
      render: (_, item) => (
        <div>
          <Typography.Text type="secondary">{summary(item.fields) || '—'}</Typography.Text>
          {item.accessories.length > 0 && (
            <div style={{ marginTop: 4 }}>
              <Tag icon={<ApartmentOutlined />}>
                {t('accessories')} ({item.accessories.length})
              </Tag>
              <Typography.Text type="secondary" className="serial">
                {item.accessories
                  .map((a) => (a.serial || a.name || '—') + (a.deleted ? ` (${t('st_deleted')})` : ''))
                  .slice(0, 4)
                  .join(' · ')}
              </Typography.Text>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'current',
      title: t('current_data'),
      render: (_, item) =>
        item.equipment ? (
          <div>
            <Link to={`/equipment/${item.equipment.id}`}>{item.equipment.display_name || item.serial}</Link>
            <div>
              <Typography.Text type="secondary">{summary(item.equipment.fields) || '—'}</Typography.Text>
            </div>
            {item.equipment.inserted_at && <Typography.Text type="secondary">{t('scan_inserted_at', { at: formatTime(item.equipment.inserted_at) })}</Typography.Text>}
          </div>
        ) : (
          '—'
        ),
    },
    {
      key: 'status',
      title: t('insert_status'),
      render: (_, item) => <Tag color={STATUS[item.status].color}>{t(STATUS[item.status].label)}</Tag>,
    },
    {
      key: 'action',
      title: t('action'),
      width: 140,
      render: (_, item) => (
        <Select
          value={actions[item.row_id]}
          onChange={(action) => setActions((a) => ({ ...a, [item.row_id]: action }))}
          style={{ width: 120 }}
          options={(!item.equipment ? ['create', 'skip'] : ['skip', 'overwrite']).map((a) => ({ value: a, label: t(`ac_${a}`) }))}
        />
      ),
    },
  ]

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Link to={back}>
            <FileTextOutlined /> {nameText(preview.document.title)}
          </Link>
          <Typography.Title level={3} style={{ margin: 0 }}>
            <DatabaseOutlined /> {t('to_equipment_title', { title: nameText(preview.document.title) })}
          </Typography.Title>
        </div>
        <div className="page-actions">
          <Button type="primary" size="large" loading={saving} danger={!chosen && removed > 0} disabled={!chosen && !removed} onClick={save}>
            {removed ? t(chosen ? 'scan_save_both' : 'scan_save_delete', { n: chosen, m: removed }) : t('save_import', { n: chosen })}
          </Button>
        </div>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          {t('to_equipment_help')}
        </Typography.Paragraph>
        <Space wrap style={{ marginBottom: 12 }}>
          {counts
            .filter(([, n]) => n > 0)
            .map(([status, n]) => (
              <Tag key={status} color={STATUS[status].color}>
                {t(STATUS[status].label)}: {n}
              </Tag>
            ))}
        </Space>
        {hasExisting && <Alert type="info" showIcon title={t('to_equipment_overwrite_help')} style={{ marginBottom: 12 }} />}
        {preview.no_code > 0 && <Alert type="warning" showIcon title={t('to_equipment_no_code', { n: preview.no_code })} style={{ marginBottom: 12 }} />}
        <Space wrap>
          <Typography.Text strong>{t('import_group')}:</Typography.Text>
          <GroupSelect value={groupId} onChange={setGroupId} placeholder={t('to_equipment_group_by_name')} style={{ minWidth: 280 }} disabled={titleGroup} />
          <Checkbox checked={titleGroup} onChange={(e) => setTitleGroup(e.target.checked)}>
            {t('to_equipment_title_group', { title: nameText(preview.document.title) })}
          </Checkbox>
          {hasExisting && (
            <>
              <Button onClick={() => setAll(['existing', 'inserted'], 'overwrite')}>{t('overwrite_all')}</Button>
              <Button onClick={() => setAll(['existing', 'inserted'], 'skip')}>{t('skip_all')}</Button>
            </>
          )}
        </Space>
      </Card>

      {deletedItems.length > 0 && <DeletedRows items={deletedItems} actions={actions} onAction={(rowId, action) => setActions((a) => ({ ...a, [rowId]: action }))} onAll={(action) => setAll(['deleted'], action)} />}

      <Table
        rowKey="row_id"
        size="small"
        bordered
        dataSource={preview.items.filter((item) => item.status !== 'deleted')}
        columns={columns}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('to_equipment_empty') }}
      />
    </div>
  )
}
