import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert, App, Button, Card, Checkbox, Result, Space, Spin, Table, Tag, Typography } from 'antd'
import { ApartmentOutlined, DatabaseOutlined, FileTextOutlined } from '@ant-design/icons'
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
}

/** New rows are added; rows the system already has are skipped until overwrite is chosen. */
const defaultAction = (item) => (item.status === 'new' ? 'create' : 'skip')

/** A few fields on one line: "key: value · key: value". */
const summary = (fields) =>
  (fields || [])
    .slice(0, 3)
    .map((f) => `${f.key}: ${String(f.value).split('\n')[0]}`)
    .join(' · ')

/**
 * «إدراج كمعدات»: the review before a scan document's rows go in the system as equipment, as for a
 * Word import: new rows, rows whose serial number exists (overwrite or skip), rows inserted before.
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

  const chosen = useMemo(() => Object.values(actions).filter((a) => a !== 'skip').length, [actions])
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

  const save = async () => {
    if (!(await requirePin())) return
    setSaving(true)
    try {
      const items = preview.items.map((item) => ({ row_id: item.row_id, action: actions[item.row_id] }))
      const { data } = await api.post(`/scan-documents/${id}/equipment`, titleGroup ? { group_from_title: true, items } : { group_id: groupId, items })
      modal.success({
        title: t('to_equipment'),
        content: [
          t('import_result', data),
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
                  .map((a) => a.serial || a.name || '—')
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
          <Button type="primary" size="large" loading={saving} disabled={!chosen} onClick={save}>
            {t('save_import', { n: chosen })}
          </Button>
        </div>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          {t('to_equipment_help')}
        </Typography.Paragraph>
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

      <Table
        rowKey="row_id"
        size="small"
        bordered
        dataSource={preview.items}
        columns={columns}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('to_equipment_empty') }}
      />
    </div>
  )
}
