import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { App, Breadcrumb, Button, Empty, Form, Input, Modal, Result, Segmented, Spin, Table, Tag, Typography } from 'antd'
import {
  ApartmentOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  AppstoreOutlined,
  CheckSquareOutlined,
  CloseOutlined,
  MinusCircleOutlined,
  CheckCircleFilled,
  DatabaseOutlined,
  DeleteOutlined,
  FileTextOutlined,
  FileWordOutlined,
  FolderAddOutlined,
  FolderOutlined,
  InsertRowBelowOutlined,
  PlusOutlined,
  ScanOutlined,
  TableOutlined,
  UnlockOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import api, { errorKey } from '../api'
import { useLang } from '../i18n'
import { useAuth } from '../auth'
import { beep } from '../download'
import { NameInput, cleanName, nameMatcher, nameText } from '../names'
import CodeScanner from '../components/CodeScanner'
import { isInserted } from '../offlineData'
import { cellText, downloadScanDocDocx, nestRows } from '../scanDocExport'
import { usePhone } from '../nav'
import { Fab, PhoneActions, PhoneHeader, PhoneList, PhoneRow, PhoneSearch, PhoneSkeleton, SelectionBar } from '../components/PhoneUI'
import useRevisionPoll from '../revisionPoll'
import { OfflineMark, UnsyncedCard } from '../components/OfflineChanges'
import { Dropdown, Popconfirm } from '../components/sheets'
import { CellInput, InsertedMark, ScanRowCards, ScanRowSheet, newColumnKey, withNameColumn } from '../components/ScanRows'

/** How long a row added from another device stays highlighted (ms). */
const FRESH_MS = 4000
/** Phones: how the rows were last shown (cards or the table) is kept on the phone. */
const VIEW_KEY = 'scan-doc-view'

function savedView() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'cards'
  } catch {
    return 'cards'
  }
}

/** The row on screen; an accessory not named on its card is found by its main row. */
const rowElement = (id, rows) => {
  const find = (rowId) => document.querySelector(`.scan-doc-rows [data-row-key="${rowId}"]`)
  return find(id) || find(rows.find((r) => r.id === id)?.parent_id)
}

const folderPath = (folderId) => `/scan-documents/folders/${folderId}`
const formatTime = (value) => (value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '—')
/** Phones: the time only for today, otherwise the date */
const shortTime = (value) => (!value ? '' : dayjs(value).isSame(dayjs(), 'day') ? dayjs(value).format('HH:mm') : dayjs(value).format('YYYY-MM-DD'))

/** "Scan documents › <folder>": links back to the pages above this one. */
/** Whether a document's rows were put in the system as equipment, and how many of those were deleted since. */
function InsertedState({ doc }) {
  const { t } = useLang()
  return (
    <>
      <InsertedTag doc={doc} />
      {doc.deleted_count > 0 && <Tag color="red">{t('scan_deleted_n', { n: doc.deleted_count })}</Tag>}
    </>
  )
}

/** All, some (n of m) or none. */
function InsertedTag({ doc }) {
  const { t } = useLang()
  const { main_rows_count: total = 0, inserted_count: done = 0 } = doc
  if (!total) return null
  if (done >= total)
    return (
      <Tag color="green" icon={<CheckCircleFilled />}>
        {t('doc_inserted')}
      </Tag>
    )
  if (done > 0) return <Tag color="gold">{t('inserted_n', { n: done, m: total })}</Tag>
  return <Tag>{t('doc_not_inserted')}</Tag>
}

function ScanBreadcrumb({ folder }) {
  const { t } = useLang()
  const items = [
    {
      title: (
        <Link to="/scan-documents">
          <ScanOutlined /> {t('scan_docs')}
        </Link>
      ),
    },
  ]
  if (folder) {
    items.push({
      title: (
        <Link to={folderPath(folder.id)}>
          <FolderOutlined /> {nameText(folder.name)}
        </Link>
      ),
    })
  }
  return <Breadcrumb className="scan-breadcrumb" items={items} />
}

/** "Within this document" / "Within the whole folder": where a scanned code must not repeat. */
function DuplicateScopeChoice({ value, onChange, folderName, block }) {
  const { t } = useLang()
  return (
    <div className="scan-dup-scope">
      <Segmented
        block={block}
        value={value}
        onChange={onChange}
        options={[
          { value: 'document', label: t('scan_dup_document'), icon: <FileTextOutlined /> },
          { value: 'folder', label: t('scan_dup_folder'), icon: <FolderOutlined /> },
        ]}
      />
      <Typography.Text type="secondary" className="scan-dup-help">
        {value === 'folder' ? t('scan_dup_folder_help', { folder: nameText(folderName) }) : t('scan_dup_document_help')}
      </Typography.Text>
    </div>
  )
}

/**
 * What is searched for. It is also kept in the address, so "back" from a document returns to it
 * (the address follows a little later: a field that waited for it would lose letters).
 */
function useSearchText() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') || '')
  const change = (text) => {
    setQ(text)
    setParams(text ? { q: text } : {}, { replace: true })
  }
  return [q, change]
}

/** A document found by its name, from any folder: its name, then its folder. */
function FoundDocuments({ documents, phone }) {
  const { t } = useLang()
  const navigate = useNavigate()
  if (phone)
    return (
      <PhoneList>
        {documents.map((d) => (
          <PhoneRow
            key={d.id}
            to={`/scan-documents/${d.id}`}
            icon={<FileTextOutlined />}
            title={
              <>
                {nameText(d.title)} <OfflineMark mark={d.offline} />
              </>
            }
            subtitle={
              <>
                <span>
                  <FolderOutlined /> {nameText(d.folder?.name)}
                </span>
                <span>{t('rows_n', { n: d.rows_count })}</span>
              </>
            }
            end={<span className="phone-row-time">{shortTime(d.updated_at)}</span>}
          />
        ))}
      </PhoneList>
    )
  return (
    <Table
      rowKey="id"
      dataSource={documents}
      onRow={(r) => ({ onClick: () => navigate(`/scan-documents/${r.id}`), style: { cursor: 'pointer' } })}
      pagination={false}
      scroll={{ x: 'max-content' }}
      columns={[
        {
          title: t('scan_doc_title'),
          dataIndex: 'title',
          render: (v, r) => (
            <Link to={`/scan-documents/${r.id}`}>
              <FileTextOutlined /> {nameText(v)} <OfflineMark mark={r.offline} />
            </Link>
          ),
        },
        { title: t('scan_folder_name'), dataIndex: ['folder', 'name'], render: nameText },
        { title: t('scan_doc_rows'), dataIndex: 'rows_count', align: 'center' },
        { title: t('updated_at'), dataIndex: 'updated_at', render: formatTime },
      ]}
    />
  )
}

/** The folders of scan documents + "new folder". A folder is made first, then documents inside it. */
export function ScanFoldersPage() {
  const { t } = useLang()
  const { requirePin } = useAuth()
  const { message } = App.useApp()
  const navigate = useNavigate()
  const phone = usePhone()
  const [list, setList] = useState(null)
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const [q, setQ] = useSearchText()
  const searching = q.trim() !== ''
  const [documents, setDocuments] = useState(null)

  const listRevision = useRef(null)
  const loadList = useCallback(
    () =>
      Promise.all([
        api.get('/scan-folders').then(({ data }) => setList(data)),
        // Their names are only needed to search; a phone copy from before the search has none
        searching && api.get('/scan-documents').then(({ data }) => setDocuments(data), () => setDocuments([])),
      ]),
    [searching],
  )
  useEffect(() => {
    loadList()
  }, [loadList])
  // A folder or document added, deleted or scanned into on another device shows up here by itself
  useRevisionPoll('/scan-folders/revision', listRevision, loadList)

  const startNew = async () => {
    if (!(await requirePin())) return
    form.setFieldsValue({ name: `${t('scan_docs')} ${dayjs().format('YYYY-MM-DD')}` })
    setOpen(true)
  }

  const create = async () => {
    const v = await form.validateFields()
    try {
      const { data } = await api.post('/scan-folders', v)
      navigate(folderPath(data.id))
    } catch (e) {
      message.error(t(errorKey(e) || 'error'))
    }
  }

  const newFolder = (
    <Modal open={open} title={t('new_scan_folder')} okText={t('confirm')} cancelText={t('cancel')} onOk={create} onCancel={() => setOpen(false)} forceRender>
      <Form form={form} layout="vertical" onFinish={create}>
        <Form.Item name="name" label={t('scan_folder_name')} rules={[{ required: true, whitespace: true }]}>
          <NameInput autoFocus />
        </Form.Item>
      </Form>
    </Modal>
  )

  const matches = nameMatcher(q)
  const folders = searching ? (list || []).filter((f) => matches(f.name)) : list
  // The document's own name first, then the ones found through their folder's name
  const inTitle = (documents || []).filter((d) => matches(d.title))
  const found = searching && documents ? [...inTitle, ...documents.filter((d) => !inTitle.includes(d) && matches(d.title, d.folder?.name))] : null
  const nothing = searching && found && list && !found.length && !folders.length
  const searchBox = (list?.length > 0 || searching) && <PhoneSearch value={q} onChange={setQ} placeholder={t('scan_docs_search')} />

  if (phone)
    return (
      <div className="page">
        <PhoneHeader title={t('scan_docs')} subtitle={list ? t('folders_n', { n: list.length }) : '\u00a0'}>
          {searchBox}
        </PhoneHeader>
        {nothing && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('scan_docs_search_none')} />}
        {found?.length > 0 && (
          <>
            <div className="scan-found-title">{t('scan_found_documents', { n: found.length })}</div>
            <FoundDocuments documents={found} phone />
          </>
        )}
        {searching && folders?.length > 0 && <div className="scan-found-title">{t('scan_found_folders', { n: folders.length })}</div>}
        {!list || (searching && !found) ? (
          <PhoneSkeleton rows={3} />
        ) : folders.length ? (
          <PhoneList>
            {folders.map((f) => (
              <PhoneRow
                key={f.id}
                to={folderPath(f.id)}
                icon={<FolderOutlined />}
                tone="amber"
                title={
                  <>
                    {nameText(f.name)} <OfflineMark mark={f.offline} />
                  </>
                }
                subtitle={
                  <>
                    <span>{t('docs_n', { n: f.documents_count })}</span>
                    <span>{t('rows_n', { n: f.rows_count })}</span>
                  </>
                }
                end={<span className="phone-row-time">{shortTime(f.last_change_at)}</span>}
              />
            ))}
          </PhoneList>
        ) : searching ? null : (
          <div className="phone-empty">
            <ScanOutlined className="phone-empty-icon" />
            <b>{t('scan_folders_empty')}</b>
            <span>{t('scan_docs_intro')}</span>
          </div>
        )}
        <Fab icon={<FolderAddOutlined />} label={t('new_scan_folder')} onClick={startNew} />
        {newFolder}
      </div>
    )

  return (
    <div className="page">
      <div className="page-head">
        <Typography.Title level={3}>
          <ScanOutlined /> {t('scan_docs')}
        </Typography.Title>
        <Button type="primary" size="large" icon={<FolderAddOutlined />} onClick={startNew}>
          {t('new_scan_folder')}
        </Button>
      </div>
      <Typography.Paragraph type="secondary">{t('scan_docs_intro')}</Typography.Paragraph>
      <div className="scan-search">{searchBox}</div>
      {searching && !found && <Spin className="page-spin" />}
      {nothing && <Empty description={t('scan_docs_search_none')} />}
      {found?.length > 0 && (
        <>
          <div className="scan-found-title">{t('scan_found_documents', { n: found.length })}</div>
          <FoundDocuments documents={found} />
        </>
      )}
      {searching && folders?.length > 0 && <div className="scan-found-title">{t('scan_found_folders', { n: folders.length })}</div>}
      {(!searching || folders?.length > 0) && (
        <Table
          rowKey="id"
          loading={!list}
          dataSource={folders || []}
          onRow={(r) => ({ onClick: () => navigate(folderPath(r.id)), style: { cursor: 'pointer' } })}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: <Empty description={t('scan_folders_empty')} /> }}
          columns={[
            {
              title: t('scan_folder_name'),
              dataIndex: 'name',
              render: (v, r) => (
                <Link to={folderPath(r.id)}>
                  <FolderOutlined /> {nameText(v)} <OfflineMark mark={r.offline} />
                </Link>
              ),
            },
            { title: t('scan_folder_docs'), dataIndex: 'documents_count', align: 'center' },
            { title: t('scan_doc_rows'), dataIndex: 'rows_count', align: 'center' },
            { title: t('updated_at'), dataIndex: 'last_change_at', render: formatTime },
            { title: t('by'), dataIndex: ['created_by', 'name'], render: (v) => v || '—' },
          ]}
        />
      )}
      {newFolder}
    </div>
  )
}

/** One folder: its documents + "new document". */
export function ScanFolderPage() {
  const { folderId } = useParams()
  const { t } = useLang()
  const { user, requirePin } = useAuth()
  const { message } = App.useApp()
  const navigate = useNavigate()
  const [folder, setFolder] = useState(null)
  const [documents, setDocuments] = useState([])
  const [missing, setMissing] = useState(false)
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const phone = usePhone()
  const [q, setQ] = useSearchText()

  const revision = useRef(null)
  const load = useCallback(
    async ({ live = false } = {}) => {
      try {
        const { data } = await api.get(`/scan-folders/${folderId}`)
        setFolder(data.folder)
        setDocuments(data.documents)
      } catch (e) {
        if (!live || e?.response?.status === 404) setMissing(true)
      }
    },
    [folderId],
  )
  useEffect(() => {
    load()
  }, [load])
  // Documents added, renamed or scanned into on another device show up here by themselves
  const liveLoad = useCallback(() => load({ live: true }), [load])
  useRevisionPoll(`/scan-folders/${folderId}/revision`, revision, liveLoad)

  if (missing) return <Result status="404" title={t('not_found')} extra={<Link to="/scan-documents">{t('scan_docs')}</Link>} />
  if (!folder) return <Spin size="large" className="page-spin" />

  const fail = (e) => message.error(t(errorKey(e) || 'error'))
  const canEdit = !!user

  const rename = async (typed) => {
    const name = cleanName(typed)
    if (!name.trim() || name === folder.name || !(await requirePin())) return
    try {
      const { data } = await api.put(`/scan-folders/${folderId}`, { name })
      setFolder(data)
    } catch (e) {
      fail(e)
    }
  }

  const removeFolder = async () => {
    if (!(await requirePin())) return
    try {
      await api.delete(`/scan-folders/${folderId}`)
      message.success(t('deleted'))
      navigate('/scan-documents')
    } catch (e) {
      fail(e)
    }
  }

  const startNew = async () => {
    if (!(await requirePin())) return
    form.setFieldsValue({ title: `${folder.name} ${documents.length + 1}`, duplicate_scope: 'document' })
    setOpen(true)
  }

  const create = async () => {
    const v = await form.validateFields()
    try {
      const { data } = await api.post('/scan-documents', { ...v, scan_folder_id: folder.id })
      navigate(`/scan-documents/${data.id}`)
    } catch (e) {
      fail(e)
    }
  }

  const newDocument = (
    <Modal open={open} title={t('new_scan_doc')} okText={t('confirm')} cancelText={t('cancel')} onOk={create} onCancel={() => setOpen(false)} forceRender>
      <Form form={form} layout="vertical" onFinish={create}>
        <Form.Item name="title" label={t('scan_doc_title')} rules={[{ required: true, whitespace: true }]}>
          <NameInput autoFocus />
        </Form.Item>
        <Form.Item name="duplicate_scope" label={t('scan_dup_scope')} initialValue="document">
          <DuplicateScopeChoice block folderName={folder.name} />
        </Form.Item>
      </Form>
    </Modal>
  )

  const matches = nameMatcher(q)
  const found = q.trim() ? documents.filter((d) => matches(d.title)) : documents
  const searchBox = (documents.length > 1 || q) && (
    <PhoneSearch value={q} onChange={setQ} placeholder={t('scan_folder_search')} />
  )
  const emptyText = documents.length ? t('scan_docs_search_none') : t('scan_folder_empty')

  if (phone)
    return (
      <div className="page">
        <PhoneHeader
          kicker={
            <span>
              <FolderOutlined /> {t('scan_docs')}
            </span>
          }
          title={
            <Typography.Text className="phone-editable" editable={canEdit ? { text: folder.name, onChange: rename, triggerType: ['icon', 'text'], maxLength: 191 } : false}>
              {nameText(folder.name)}
            </Typography.Text>
          }
          subtitle={t('docs_n', { n: documents.length })}
          more={[
            canEdit
              ? {
                  key: 'delete',
                  icon: <DeleteOutlined />,
                  label: t('delete'),
                  danger: true,
                  onClick: removeFolder,
                  confirm: { title: t('delete_scan_folder_confirm', { n: documents.length }) },
                }
              : { key: 'unlock', icon: <UnlockOutlined />, label: t('unlock_to_edit'), onClick: requirePin },
          ]}
        >
          {searchBox}
        </PhoneHeader>
        {found.length ? (
          <PhoneList>
            {found.map((d) => (
              <PhoneRow
                key={d.id}
                to={`/scan-documents/${d.id}`}
                icon={<FileTextOutlined />}
                title={
                  <>
                    {nameText(d.title)} <OfflineMark mark={d.offline} />
                  </>
                }
                subtitle={
                  <>
                    <span>{t('rows_n', { n: d.rows_count })}</span>
                    <span>{t(d.duplicate_scope === 'folder' ? 'scan_dup_folder' : 'scan_dup_document')}</span>
                  </>
                }
                meta={(d.main_rows_count > 0 || d.deleted_count > 0) && <InsertedState doc={d} />}
                end={<span className="phone-row-time">{shortTime(d.updated_at)}</span>}
              />
            ))}
          </PhoneList>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
        )}
        <Fab icon={<PlusOutlined />} label={t('new_scan_doc')} onClick={startNew} />
        {newDocument}
      </div>
    )

  return (
    <div className="page">
      <ScanBreadcrumb />
      <div className="page-head">
        <Typography.Title level={3} style={{ margin: 0 }} editable={canEdit ? { text: folder.name, onChange: rename, triggerType: ['icon'], maxLength: 191 } : false}>
          {nameText(folder.name)}
        </Typography.Title>
        <div className="page-actions">
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={startNew}>
            {t('new_scan_doc')}
          </Button>
          {canEdit ? (
            <Popconfirm title={t('delete_scan_folder_confirm', { n: documents.length })} okText={t('delete')} okButtonProps={{ danger: true }} cancelText={t('cancel')} onConfirm={removeFolder}>
              <Button danger icon={<DeleteOutlined />}>
                {t('delete')}
              </Button>
            </Popconfirm>
          ) : (
            <Button icon={<UnlockOutlined />} onClick={requirePin}>
              {t('unlock_to_edit')}
            </Button>
          )}
        </div>
      </div>
      <div className="scan-search">{searchBox}</div>
      <Table
        rowKey="id"
        dataSource={found}
        onRow={(r) => ({ onClick: () => navigate(`/scan-documents/${r.id}`), style: { cursor: 'pointer' } })}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: <Empty description={emptyText} /> }}
        columns={[
          {
            title: t('scan_doc_title'),
            dataIndex: 'title',
            render: (v, r) => (
              <Link to={`/scan-documents/${r.id}`}>
                <FileTextOutlined /> {nameText(v)} <OfflineMark mark={r.offline} />
              </Link>
            ),
          },
          { title: t('scan_doc_rows'), dataIndex: 'rows_count', align: 'center' },
          { title: t('to_equipment'), key: 'inserted', render: (_, r) => <InsertedState doc={r} /> },
          {
            title: t('scan_dup_scope'),
            dataIndex: 'duplicate_scope',
            render: (v) => (v === 'folder' ? <Tag color="blue">{t('scan_dup_folder')}</Tag> : <Tag>{t('scan_dup_document')}</Tag>),
          },
          { title: t('updated_at'), dataIndex: 'updated_at', render: formatTime },
          { title: t('by'), dataIndex: ['created_by', 'name'], render: (v) => v || '—' },
        ]}
      />
      {newDocument}
    </div>
  )
}

/**
 * The document with only its new and edited rows asked from the server, put together with the rows
 * this screen has. Null when that cannot be done (no stamp, a row missing here, the phone's copy):
 * the whole document is then loaded.
 */
async function changesSince(id, stamp, known, current) {
  if (!stamp) return null
  try {
    const { data } = await api.get(`/scan-documents/${id}/changes`, { params: { since: stamp } })
    if (data.document.revision < known) return null // the data was put back from a backup
    const byId = new Map([...current(), ...data.rows].map((r) => [r.id, r]))
    if (data.all.some(([rowId]) => !byId.has(rowId))) return null
    return { document: data.document, stamp: data.stamp, rows: data.all.map(([rowId, equipment_id, equipment_deleted_at]) => ({ ...byId.get(rowId), equipment_id, equipment_deleted_at })) }
  } catch {
    return null
  }
}

/** One scan document: the scanner, the editable table and the Word download. */
export function ScanDocumentPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t } = useLang()
  const { user, requirePin } = useAuth()
  const { message } = App.useApp()
  const [doc, setDoc] = useState(null)
  const [rows, setRows] = useState([])
  const [missing, setMissing] = useState(false)
  const [scanning, setScanning] = useState(false)
  // The main row the scanner adds accessory rows under, or null for main rows
  const [scanParent, setScanParent] = useState(null)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const phone = usePhone()
  const [view, setView] = useState(savedView) // phones: cards | table
  const [opened, setOpened] = useState(null) // phones: the main row open in the sheet, { id, tab }
  // What the camera fills besides a new row: { draft } for accessories, { replace } for one row's number
  const [scanTarget, setScanTarget] = useState(null)
  const [selected, setSelected] = useState(null) // a Set of main row ids while choosing rows
  const [marking, setMarking] = useState(false)

  const [fresh, setFresh] = useState([]) // ids of rows just added from another device
  const revision = useRef(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const stamp = useRef(null) // when the rows here were read on the server (see changesSince)

  const load = useCallback(
    async ({ live = false } = {}) => {
      try {
        const data = (live && (await changesSince(id, stamp.current, revision.current, () => rowsRef.current))) || (await api.get(`/scan-documents/${id}`)).data
        revision.current = data.document.revision
        stamp.current = data.stamp ?? null
        if (live) {
          const known = new Set(rowsRef.current.map((r) => r.id))
          const added = data.rows.filter((r) => !known.has(r.id)).map((r) => r.id)
          if (added.length) {
            beep(true)
            setFresh((f) => [...f, ...added])
            setTimeout(() => setFresh((f) => f.filter((x) => !added.includes(x))), FRESH_MS)
          }
        }
        setDoc(data.document)
        setRows(data.rows)
      } catch (e) {
        if (!live || e?.response?.status === 404) setMissing(true)
      }
    },
    [id],
  )
  useEffect(() => {
    load()
  }, [load])
  // Rows scanned on a phone appear here within a second or two
  const liveLoad = useCallback(() => load({ live: true }), [load])
  useRevisionPoll(`/scan-documents/${id}/revision`, revision, liveLoad)

  // A row opened from the scan page (?row=<id>): marked, and brought into view once the rows are in
  const [searchParams] = useSearchParams()
  const foundRow = Number(searchParams.get('row')) || null
  const rowsIn = rows.length > 0
  useEffect(() => {
    if (foundRow && rowsIn) rowElement(foundRow, rowsRef.current)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [foundRow, rowsIn])

  // Bring the newest row into view
  const lastFresh = fresh[fresh.length - 1]
  useEffect(() => {
    if (lastFresh) rowElement(lastFresh, rowsRef.current)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [lastFresh])

  if (missing) return <Result status="404" title={t('not_found')} extra={<Link to="/scan-documents">{t('scan_docs')}</Link>} />
  if (!doc) return <Spin size="large" className="page-spin" />

  const fail = (e) => message.error(t(errorKey(e) || 'error'))

  const startScan = async () => {
    if (!(await requirePin())) return
    setScanParent(null)
    setScanTarget(null)
    setScanning(true)
  }

  /** From a row's sheet: accessories with the name typed there, or one row's number. */
  const scanInto = async (row, target) => {
    if (!(await requirePin())) return
    setScanParent(target.replace ? null : row)
    setScanTarget(target)
    setScanning(true)
  }

  const addColumns = async (columns) => {
    const { data } = await api.put(`/scan-documents/${id}`, { columns })
    setDoc(data.document)
    setRows(data.rows)
  }

  /** The typed cells of a new accessory; its name goes in the name column, added if there is none. */
  const draftCells = async ({ name, cells }) => {
    const filled = Object.fromEntries(Object.entries(cells).filter(([, value]) => value.trim()))
    if (!name.trim()) return filled
    const { columns, key, added } = withNameColumn(doc, t('scan_name_field'))
    if (added) await addColumns(columns)
    return { ...filled, [key]: name.trim() }
  }

  /** The row just added, with its typed cells. */
  const fillRow = async (row, cells) => {
    let saved = row
    if (Object.keys(cells).length) saved = { ...row, ...(await api.put(`/scan-documents/${id}/rows/${row.id}`, { cells })).data }
    setRows((rs) => (rs.some((r) => r.id === row.id) ? rs.map((r) => (r.id === row.id ? { ...r, ...saved } : r)) : [...rs, saved]))
  }

  const duplicateText = (data) => {
    // With "within the whole folder" the code may be in another document of the folder
    const elsewhere = data.document && data.document.id !== doc.id
    return elsewhere
      ? t('scan_duplicate_in_doc', { title: nameText(data.document.title), n: data.row_number, code: data.row.code })
      : t('scan_duplicate_row', { n: data.row_number, code: data.row.code })
  }

  /** An accessory typed in the row's sheet. */
  const addAccessory = async (parent, draft) => {
    if (!(await requirePin())) return false
    try {
      const cells = await draftCells(draft)
      const code = draft.code.trim()
      const { data } = code ? await api.post(`/scan-documents/${id}/scan`, { code, parent_id: parent.id }) : await api.post(`/scan-documents/${id}/rows`, { parent_id: parent.id })
      if (code && data.status !== 'added') {
        beep(false)
        message.warning(duplicateText(data))
        return false
      }
      await fillRow(code ? data.row : data, cells)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  const addField = async (label) => {
    if (!(await requirePin())) return false
    try {
      await addColumns([...doc.columns, { key: newColumnKey(), label }])
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  /** Marks the chosen rows as inserted as equipment, or takes the mark off. */
  const markInserted = async (inserted) => {
    if (!(await requirePin())) return
    setMarking(true)
    try {
      const { data } = await api.post(`/scan-documents/${id}/inserted`, { row_ids: [...selected], inserted })
      revision.current = data.document.revision
      stamp.current = data.stamp
      setDoc(data.document)
      setRows(data.rows)
      setSelected(null)
      if (data.marked) message.success(t(inserted ? 'scan_marked_n' : 'scan_unmarked_n', { n: data.marked }))
      if (data.deleted) message.warning(t('scan_mark_deleted_n', { n: data.deleted }), 6)
    } catch (e) {
      fail(e)
    } finally {
      setMarking(false)
    }
  }

  /** Scans accessory rows under this main row. */
  const scanAccessories = async (row) => {
    if (!(await requirePin())) return
    setScanTarget(null)
    setScanParent(row)
    setScanning(true)
  }

  /** Called by the scanner for each code read; the answer is shown on the camera screen. */
  const onCode = async (code, { photo } = {}) => {
    try {
      if (scanTarget?.replace) {
        const row = scanTarget.replace
        const { data } = await api.put(`/scan-documents/${id}/rows/${row.id}`, { code })
        setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...data } : r)))
        beep(true)
        setScanning(false)
        setScanTarget(null)
        return null
      }
      const cells = scanTarget?.draft ? await draftCells(scanTarget.draft) : {}
      // Text read by the camera comes with a photo of the line, kept with the new row
      const parent_id = scanParent?.id ?? null
      let body = parent_id ? { code, parent_id } : { code }
      if (photo) {
        body = new FormData()
        body.append('code', code)
        body.append('photo', photo, 'line.jpg')
        if (parent_id) body.append('parent_id', String(parent_id))
      }
      const { data } = await api.post(`/scan-documents/${id}/scan`, body)
      if (data.status === 'added') {
        beep(true)
        await fillRow(data.row, cells)
        return { type: 'success', text: t('scan_added_row', { n: data.row_number, code: data.row.code }) }
      }
      beep(false)
      return { type: 'warning', text: duplicateText(data) }
    } catch (e) {
      beep(false)
      return { type: 'error', text: t(errorKey(e) || 'error') }
    }
  }

  const closeScanner = () => {
    setScanning(false)
    setScanParent(null)
    setScanTarget(null)
    load({ live: true }) // rows another phone may have added meanwhile
  }

  const saveTitle = async (typed) => {
    const title = cleanName(typed)
    if (!title.trim() || title === doc.title || !(await requirePin())) return
    try {
      const { data } = await api.put(`/scan-documents/${id}`, { title })
      setDoc(data.document)
    } catch (e) {
      fail(e)
    }
  }

  const saveRow = async (row, change) => {
    try {
      const { data } = await api.put(`/scan-documents/${id}/rows/${row.id}`, change)
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...data } : r)))
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  /** An empty row at the end, or an empty accessory row under `parent`. */
  const addRow = async (parent = null) => {
    if (!(await requirePin())) return
    try {
      const { data } = await api.post(`/scan-documents/${id}/rows`, parent ? { parent_id: parent.id } : undefined)
      setRows((rs) => (rs.some((r) => r.id === data.id) ? rs : [...rs, data]))
      if (phone && !parent) setOpened({ id: data.id, tab: 'data' })
    } catch (e) {
      fail(e)
    }
  }

  const removeRow = async (row) => {
    try {
      await api.delete(`/scan-documents/${id}/rows/${row.id}`)
      // Its accessory rows are deleted with it
      setRows((rs) => rs.filter((r) => r.id !== row.id && r.parent_id !== row.id))
    } catch (e) {
      fail(e)
    }
  }

  const removeDoc = async () => {
    if (!(await requirePin())) return
    try {
      await api.delete(`/scan-documents/${id}`)
      message.success(t('deleted'))
      navigate(doc.folder ? folderPath(doc.folder.id) : '/scan-documents')
    } catch (e) {
      fail(e)
    }
  }

  const saveScope = async (duplicate_scope) => {
    if (duplicate_scope === doc.duplicate_scope || !(await requirePin())) return
    try {
      const { data } = await api.put(`/scan-documents/${id}`, { duplicate_scope })
      setDoc(data.document)
    } catch (e) {
      fail(e)
    }
  }
  const scopeLabel = t(doc.duplicate_scope === 'folder' ? 'scan_dup_folder' : 'scan_dup_document')

  const saveColumns = async (columns) => {
    try {
      const { data } = await api.put(`/scan-documents/${id}`, { columns })
      setDoc(data.document)
      setRows(data.rows)
      setColumnsOpen(false)
      message.success(t('saved'))
    } catch (e) {
      fail(e)
    }
  }

  const exportWord = async () => {
    setExporting(true)
    try {
      await downloadScanDocDocx(doc, rows, { t })
    } catch {
      message.error(t('error'))
    } finally {
      setExporting(false)
    }
  }

  const canEdit = !!user
  const toEquipment = () => navigate(`/scan-documents/${id}/equipment`)
  const mainRows = rows.filter((r) => r.parent_id == null && r.code)
  const insertedRows = mainRows.filter(isInserted).length
  // Their equipment was deleted and they stayed here: decided about in the review («إدراج كمعدات»)
  const deletedRows = mainRows.filter((r) => r.equipment_deleted_at && !isInserted(r)).length
  const insertedTag = (
    <>
      {insertedRows > 0 && (
        <Tag color="green" icon={<CheckCircleFilled />}>
          {t('inserted_n', { n: insertedRows, m: mainRows.length })}
        </Tag>
      )}
      {deletedRows > 0 && <Tag color="red">{t('scan_deleted_n', { n: deletedRows })}</Tag>}
    </>
  )
  // Main rows numbered 1, 2, 3…, each followed by its accessory rows (3-1, 3-2…)
  const shown = nestRows(rows)
  const tableColumns = [
    ...doc.columns.map((c) => ({
      key: c.key,
      title: c.label,
      width: c.key === 'no' ? 56 : undefined,
      align: c.key === 'no' ? 'center' : undefined,
      render: (_, row, index) => {
        if (c.key === 'no')
          return (
            <span style={{ whiteSpace: 'nowrap' }}>
              {cellText(c, row, index)}
              {/* Put in the system as equipment («إدراج كمعدات»), or marked so */}
              <InsertedMark row={row} />
            </span>
          )
        if (c.key === 'scanned_at') return <span style={{ whiteSpace: 'nowrap' }}>{cellText(c, row, index)}</span>
        // The photo of the line read (camera's text mode) is kept on the server, not shown here
        if (c.key === 'code') {
          return canEdit ? (
            <CellInput className="scan-doc-code" dir="ltr" value={row.code} onSave={(code) => saveRow(row, { code })} />
          ) : (
            <span className="serial">{cellText(c, row, index)}</span>
          )
        }
        if (!canEdit) return <span>{cellText(c, row, index)}</span>
        return <CellInput multiline value={row.cells?.[c.key]} onSave={(value) => saveRow(row, { cells: { [c.key]: value } })} />
      },
    })),
    ...(canEdit
      ? [
          {
            key: 'accessory',
            width: 48,
            render: (_, row) =>
              !row.child &&
              (phone ? (
                <Button size="small" type="text" icon={<ApartmentOutlined />} aria-label={t('add_accessory')} onClick={() => setOpened({ id: row.id, tab: 'accessories' })} />
              ) : (
                <Dropdown
                  trigger={['click']}
                  menu={{
                    items: [
                      { key: 'scan', icon: <ScanOutlined />, label: t('scan_accessory_scan') },
                      { key: 'row', icon: <InsertRowBelowOutlined />, label: t('scan_accessory_row') },
                    ],
                    onClick: ({ key }) => (key === 'scan' ? scanAccessories(row) : addRow(row)),
                  }}
                >
                  <Button size="small" type="text" icon={<ApartmentOutlined />} aria-label={t('add_accessory')} title={t('add_accessory')} />
                </Dropdown>
              )),
          },
          {
            key: 'delete',
            width: 48,
            render: (_, row) => (
              <Popconfirm title={row.accessories ? t('delete_row_accessories_confirm', { n: row.accessories }) : t('delete_row_confirm')} okText={t('delete')} okButtonProps={{ danger: true }} cancelText={t('cancel')} onConfirm={() => removeRow(row)}>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={t('delete')} />
              </Popconfirm>
            ),
          },
        ]
      : []),
  ]

  // Choosing rows to mark as inserted: main rows with a scanned text, the only ones inserted
  const pickAll = () => setSelected(new Set(mainRows.map((r) => r.id)))
  const restRows = mainRows.filter((r) => !isInserted(r) && !r.equipment_deleted_at)
  const pickRest = () => setSelected(new Set(restRows.map((r) => r.id)))
  const toggle = (rowId) =>
    setSelected((s) => {
      const next = new Set(s)
      if (!next.delete(rowId)) next.add(rowId)
      return next
    })
  const unmarkConfirm = { title: t('scan_unmark_confirm', { n: selected?.size || 0 }), description: t('scan_unmark_help') }
  const picker = selected && (
    <div className="scan-pick">
      <Typography.Text type="secondary">{t('scan_pick_help')}</Typography.Text>
      <div className="scan-pick-actions">
        <Button onClick={pickAll}>{t('scan_pick_all', { n: mainRows.length })}</Button>
        <Button onClick={pickRest} disabled={!restRows.length}>
          {t('scan_pick_rest', { n: restRows.length })}
        </Button>
        {!phone && (
          <>
            <Button type="primary" icon={<CheckCircleFilled />} loading={marking} disabled={!selected.size} onClick={() => markInserted(true)}>
              {t('scan_mark_n', { n: selected.size })}
            </Button>
            <Popconfirm {...unmarkConfirm} okText={t('scan_unmark')} cancelText={t('cancel')} disabled={!selected.size} onConfirm={() => markInserted(false)}>
              <Button icon={<MinusCircleOutlined />} disabled={!selected.size || marking}>
                {t('scan_unmark')}
              </Button>
            </Popconfirm>
            <Button type="text" icon={<CloseOutlined />} onClick={() => setSelected(null)}>
              {t('cancel')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
  const changeView = (value) => {
    setView(value)
    try {
      localStorage.setItem(VIEW_KEY, value)
    } catch {
      /* private browsing: not remembered */
    }
  }
  const rowClass = (r) =>
    [r.child && 'scan-doc-row-child', fresh.includes(r.id) && 'scan-doc-row-new', r.id === foundRow && 'scan-doc-row-found', r.offline && `scan-doc-row-offline scan-doc-row-offline-${r.offline}`].filter(Boolean).join(' ')

  // Phones: scanning is the floating button, the rest are tiles
  const phoneHead = phone && (
    <>
      <PhoneHeader
        kicker={
          doc.folder ? (
            <Link to={folderPath(doc.folder.id)}>
              <FolderOutlined /> {nameText(doc.folder.name)}
            </Link>
          ) : (
            t('scan_docs')
          )
        }
        title={
          <Typography.Text className="phone-editable" editable={canEdit ? { text: doc.title, onChange: saveTitle, triggerType: ['icon', 'text'], maxLength: 191 } : false}>
            {nameText(doc.title)}
          </Typography.Text>
        }
        subtitle={
          <>
            {t('rows_n', { n: rows.length })} {insertedTag}
          </>
        }
      />
      <PhoneActions
        max={5}
        actions={[
          { key: 'word', icon: <FileWordOutlined />, label: t('download_word'), onClick: exportWord, loading: exporting, disabled: !rows.length },
          { key: 'row', icon: <InsertRowBelowOutlined />, label: t('add_row'), onClick: () => addRow(), hidden: !canEdit },
          { key: 'equipment', icon: <DatabaseOutlined />, label: t('to_equipment'), onClick: toEquipment, hidden: !canEdit, disabled: !mainRows.length },
          { key: 'select', icon: <CheckSquareOutlined />, label: t('scan_pick'), onClick: () => setSelected(new Set()), hidden: !canEdit, disabled: !mainRows.length },
          { key: 'columns', icon: <TableOutlined />, label: t('edit_columns'), onClick: () => setColumnsOpen(true), hidden: !canEdit },
          {
            key: 'delete',
            icon: <DeleteOutlined />,
            label: t('delete'),
            danger: true,
            onClick: removeDoc,
            hidden: !canEdit,
            confirm: { title: t('delete_scan_doc_confirm') },
          },
          { key: 'unlock', icon: <UnlockOutlined />, label: t('unlock_to_edit'), onClick: requirePin, hidden: canEdit },
        ]}
      />
    </>
  )

  return (
    <div className="page">
      {phone ? (
        phoneHead
      ) : (
        <>
          <ScanBreadcrumb folder={doc.folder} />
          <div className="page-head">
            <div>
              <Typography.Title level={3} style={{ margin: 0 }} editable={canEdit ? { text: doc.title, onChange: saveTitle, triggerType: ['icon'], maxLength: 191 } : false}>
                {nameText(doc.title)}
              </Typography.Title>
              {insertedTag}
            </div>
            <div className="page-actions">
              <Button type="primary" size="large" icon={<ScanOutlined />} onClick={startScan}>
                {t('scan_start')}
              </Button>
              <Button icon={<FileWordOutlined />} loading={exporting} onClick={exportWord} disabled={!rows.length}>
                {t('download_word')}
              </Button>
              {canEdit ? (
                <>
                  <Button icon={<InsertRowBelowOutlined />} onClick={() => addRow()}>
                    {t('add_row')}
                  </Button>
                  <Button icon={<DatabaseOutlined />} onClick={toEquipment} disabled={!mainRows.length}>
                    {t('to_equipment')}
                  </Button>
                  <Button icon={<CheckSquareOutlined />} onClick={() => setSelected(selected ? null : new Set())} disabled={!mainRows.length}>
                    {t('scan_pick')}
                  </Button>
                  <Button icon={<TableOutlined />} onClick={() => setColumnsOpen(true)}>
                    {t('edit_columns')}
                  </Button>
                  <Popconfirm title={t('delete_scan_doc_confirm')} okText={t('delete')} okButtonProps={{ danger: true }} cancelText={t('cancel')} onConfirm={removeDoc}>
                    <Button danger icon={<DeleteOutlined />}>
                      {t('delete')}
                    </Button>
                  </Popconfirm>
                </>
              ) : (
                <Button icon={<UnlockOutlined />} onClick={requirePin}>
                  {t('unlock_to_edit')}
                </Button>
              )}
            </div>
          </div>
        </>
      )}

      <UnsyncedCard changes={doc.offline_changes} />

      <div className="scan-doc-options">
        <Typography.Text strong>{t('scan_dup_scope')}:</Typography.Text>
        <DuplicateScopeChoice value={doc.duplicate_scope} onChange={saveScope} folderName={doc.folder?.name} />
      </div>

      {phone && rows.length > 0 && (
        <Segmented
          block
          className="scan-view"
          value={view}
          onChange={changeView}
          options={[
            { value: 'cards', label: t('scan_view_cards'), icon: <AppstoreOutlined /> },
            { value: 'table', label: t('scan_view_table'), icon: <TableOutlined /> },
          ]}
        />
      )}
      {picker}
      <div className="scan-doc-rows">
        {phone && view === 'cards' && rows.length > 0 ? (
          <ScanRowCards doc={doc} shown={shown} selected={selected} onToggle={toggle} onOpen={(row, tab) => setOpened({ id: row.id, tab })} canEdit={canEdit} className={rowClass} />
        ) : (
          <Table
            className="scan-doc-table"
            rowKey="id"
            rowClassName={rowClass}
            rowSelection={
              selected
                ? {
                    selectedRowKeys: [...selected],
                    onChange: (keys) => setSelected(new Set(keys)),
                    getCheckboxProps: (r) => ({ disabled: r.child || !r.code }),
                    renderCell: (_, r, index, box) => (r.child || !r.code ? null : box),
                  }
                : undefined
            }
            size="small"
            bordered
            dataSource={shown}
            columns={tableColumns}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: <Empty description={t('scan_doc_empty')} /> }}
          />
        )}

      </div>

      {phone && !selected && <Fab icon={<ScanOutlined />} label={t('scan_start')} onClick={startScan} />}
      {phone && selected && (
        <SelectionBar
          count={selected.size}
          onClose={() => setSelected(null)}
          actions={[
            { key: 'mark', icon: <CheckCircleFilled />, label: t('scan_mark'), onClick: () => markInserted(true), loading: marking },
            { key: 'unmark', icon: <MinusCircleOutlined />, label: t('scan_unmark'), onClick: () => markInserted(false), disabled: marking, confirm: { ...unmarkConfirm, okText: t('scan_unmark') } },
          ]}
        />
      )}
      {phone && (
        <ScanRowSheet
          doc={doc}
          shown={shown}
          rowId={opened?.id}
          tab={opened?.tab || 'accessories'}
          onTab={(tab) => setOpened((o) => o && { ...o, tab })}
          onClose={() => setOpened(null)}
          scanning={scanning}
          canEdit={canEdit}
          onUnlock={requirePin}
          onSave={saveRow}
          onAdd={addAccessory}
          onScan={scanInto}
          onRemove={removeRow}
          onAddColumn={addField}
        />
      )}
      <ColumnsModal open={columnsOpen} columns={doc.columns} onCancel={() => setColumnsOpen(false)} onSave={saveColumns} />
      <CodeScanner
        open={scanning}
        onClose={closeScanner}
        onCode={onCode}
        busyText="scanner_adding"
        title={
          scanTarget?.replace
            ? t('scan_row_code')
            : scanParent
            ? `${t('scan_accessories_of', { code: scanParent.code || scanParent.no })}${scanTarget?.draft?.name.trim() ? ` · ${scanTarget.draft.name.trim()}` : ''} · ${t('scan_dup_scope')}: ${scopeLabel}`
            : `${t('scan_doc_scanner_title', { title: nameText(doc.title) })} · ${t('scan_dup_scope')}: ${scopeLabel}`
        }
      />
    </div>
  )
}

/** Rename, reorder, add and remove the table's columns. The scanned text column cannot be removed. */
function ColumnsModal({ open, columns, onCancel, onSave }) {
  const { t } = useLang()
  const [draft, setDraft] = useState(columns)
  // Start from the current columns each time the window opens (not while it is open)
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) setDraft(columns)
    wasOpen.current = open
  }, [open, columns])

  const set = (index, label) => setDraft((d) => d.map((c, i) => (i === index ? { ...c, label } : c)))
  const move = (index, step) =>
    setDraft((d) => {
      const next = [...d]
      const [item] = next.splice(index, 1)
      next.splice(index + step, 0, item)
      return next
    })
  const remove = (index) => setDraft((d) => d.filter((_, i) => i !== index))
  const valid = draft.every((c) => c.label.trim())

  return (
    <Modal open={open} title={t('edit_columns')} okText={t('save')} cancelText={t('cancel')} onCancel={onCancel} onOk={() => onSave(draft.map((c) => ({ ...c, label: c.label.trim() })))} okButtonProps={{ disabled: !valid }}>
      {draft.map((c, i) => (
        <div key={c.key} style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <Input value={c.label} placeholder={t('column_name')} onChange={(e) => set(i, e.target.value)} status={c.label.trim() ? undefined : 'error'} maxLength={100} />
          <Button icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, -1)} aria-label="up" />
          <Button icon={<ArrowDownOutlined />} disabled={i === draft.length - 1} onClick={() => move(i, 1)} aria-label="down" />
          <Button danger icon={<DeleteOutlined />} disabled={c.key === 'code'} onClick={() => remove(i)} aria-label={t('delete')} />
        </div>
      ))}
      <Button type="dashed" block icon={<PlusOutlined />} onClick={() => setDraft((d) => [...d, { key: newColumnKey(), label: '' }])} disabled={draft.length >= 30}>
        {t('add_column')}
      </Button>
    </Modal>
  )
}
