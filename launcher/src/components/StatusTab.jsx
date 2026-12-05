import { useState } from 'react'
import { Alert, Button, Card, Form, Input, Modal, QRCode, Select, Space, Tag, Tooltip, Typography } from 'antd'
import {
  ApiOutlined,
  CheckCircleFilled,
  ClusterOutlined,
  CloseCircleFilled,
  CloudDownloadOutlined,
  CopyOutlined,
  ExclamationCircleFilled,
  ExportOutlined,
  FolderOpenOutlined,
  GlobalOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  MobileOutlined,
  PlayCircleFilled,
  PoweroffOutlined,
  PrinterOutlined,
  RedoOutlined,
  ReloadOutlined,
  UnlockOutlined,
  WifiOutlined,
} from '@ant-design/icons'
import { useLauncher } from '../App.jsx'

const launcher = window.launcher

const PHASE_LOOK = {
  running: 'ok',
  starting: 'busy',
  stopping: 'busy',
  problem: 'warn',
  failed: 'error',
  stopped: 'off',
  no_root: 'error',
}

const PART_COLOR = { running: 'success', starting: 'processing', restarting: 'processing', failed: 'error', stopped: 'default', off: 'default' }

export const StepIcon = ({ status }) =>
  status === 'ok' ? <CheckCircleFilled className="c-ok" />
  : status === 'warn' ? <ExclamationCircleFilled className="c-warn" />
  : status === 'error' ? <CloseCircleFilled className="c-error" />
  : status === 'running' ? <LoadingOutlined className="c-busy" />
  : <MinusCircleOutlined className="c-off" />

export const formatTime = (time, lang, withDate = false) =>
  new Date(time).toLocaleString(lang === 'ar' ? 'ar-u-nu-latn' : 'en-GB', withDate ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function Copyable({ text }) {
  const { t, message } = useLauncher()
  return (
    <span className="copyable">
      <bdi className="mono">{text}</bdi>
      <Tooltip title={t('copy')}>
        <Button
          size="small"
          type="text"
          icon={<CopyOutlined />}
          onClick={() => {
            navigator.clipboard.writeText(text)
            message.success(t('copied'))
          }}
        />
      </Tooltip>
    </span>
  )
}

/** A QR code phones scan; pressed, it is shown big (to scan from further away). */
export function BigQr({ value, label, hint }) {
  const { t } = useLauncher()
  const [big, setBig] = useState(false)
  return (
    <div className="qr">
      <button type="button" className="qr-button" onClick={() => setBig(true)} title={t('qr_enlarge')}>
        <QRCode value={value} size={132} bordered={false} />
      </button>
      <div className="qr-label">{label}</div>
      {hint && <div className="qr-hint">{hint}</div>}
      <Modal open={big} footer={null} onCancel={() => setBig(false)} width={440} centered title={label}>
        <div className="qr-big">
          <QRCode value={value} size={360} bordered={false} />
          {hint && <Typography.Paragraph type="secondary">{hint}</Typography.Paragraph>}
        </div>
      </Modal>
    </div>
  )
}

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1)

const KIND_ICON = { wifi: <WifiOutlined />, hotspot: <WifiOutlined />, phone: <MobileOutlined />, ethernet: <ApiOutlined />, other: <GlobalOutlined /> }
const HOTSPOT_ID = 'hotspot'

/**
 * The networks the system can run on, picked before Start: only devices on the picked one (and
 * this computer) reach the system. On Windows this computer's own hotspot is listed even while
 * off: picking it opens it with the system. While the system runs, the picked one is shown.
 */
function NetworkPick({ value, onChange, up }) {
  const { t, state } = useLauncher()
  const [busy, setBusy] = useState(false)
  const { info, settings } = state
  const networks = info.networks || []
  const isWin = state.platform === 'win32'

  if (up || ['starting', 'stopping'].includes(state.phase)) {
    const main = info.main
    return (
      <div className="net-pick">
        <span className="net-pick-label"><ClusterOutlined /> {t('net_pick')}</span>
        {main ? (
          <span>
            <span className="net-icon">{KIND_ICON[main.kind] || KIND_ICON.other}</span> <b>{main.name}</b> <bdi className="mono muted">{main.ip}</bdi>
          </span>
        ) : (
          <span>{settings.networkName || '—'}</span>
        )}
        {up && <span className="muted small">{t('net_change_hint')}</span>}
      </div>
    )
  }

  const label = (n) => (
    <span className="net-option">
      <span className="net-icon">{KIND_ICON[n.kind] || KIND_ICON.other}</span>
      <span className="net-name">{n.name}</span>
      {n.kind && <span className="muted small">({t(`net_kind_${n.kind}`)})</span>}
      {n.ip ? <bdi className="mono muted small">{n.ip}</bdi> : null}
      {n.tag}
    </span>
  )
  const options = networks.map((n) => ({ value: n.choice, label: label({ ...n, tag: n.choice === info.suggested && !settings.network ? <Tag color="blue">{t('net_suggested')}</Tag> : null }) }))
  if (isWin && !options.some((o) => o.value === HOTSPOT_ID)) {
    options.push({ value: HOTSPOT_ID, label: label({ name: settings.hotspotSsid || 'repo', kind: 'hotspot', tag: <Tag>{t('net_hotspot_opens')}</Tag> }) })
  }
  if (value && !options.some((o) => o.value === value)) {
    options.unshift({ value, label: label({ name: settings.networkName || value, kind: null, tag: <Tag color="warning">{t('net_not_connected')}</Tag> }) })
  }
  const refresh = async () => {
    setBusy(true)
    await launcher.networks()
    setBusy(false)
  }

  return (
    <div className="net-pick">
      <span className="net-pick-label"><ClusterOutlined /> {t('net_pick')}</span>
      <Select className="net-select" value={value || undefined} placeholder={t('net_pick_placeholder')} options={options} onChange={onChange} notFoundContent={t('net_none')} popupMatchSelectWidth={false} />
      <Tooltip title={t('refresh')}>
        <Button icon={<ReloadOutlined />} loading={busy} onClick={refresh} />
      </Tooltip>
      <span className="muted small net-pick-hint">{t('net_pick_hint')}</span>
    </div>
  )
}

/** What could stop the system on this computer (charger, battery, disk, updates, clock), with what to do. */
function DeviceAlerts() {
  const { t, state } = useLauncher()
  const alerts = state.device?.active ? state.device.alerts : []
  if (!alerts.length) return null
  return (
    <div className="device-alerts">
      {alerts.map((a) => (
        <Alert key={a.id} showIcon type={a.level === 'error' ? 'error' : 'warning'} message={t(`dev_${a.k}`, a.p)} description={t(`dev_${a.k}_do`, a.p)} />
      ))}
    </div>
  )
}

/** This computer while the system runs: power, disk, sleep, screen, lid, updates, clock. */
function DeviceCard() {
  const { t, lang, state, message } = useLauncher()
  const [busy, setBusy] = useState(null)
  const d = state.device
  if (!d?.active) return null
  const isWin = state.platform === 'win32'
  const alert = (id) => d.alerts.find((a) => a.id === id)
  const look = (a) => (a ? (a.level === 'error' ? 'error' : 'warn') : 'ok')

  const check = async () => {
    setBusy('check')
    await launcher.deviceCheck()
    setBusy(null)
  }
  const allowLid = async () => {
    setBusy('lid')
    const r = await launcher.deviceLid()
    setBusy(null)
    if (r?.ok) message.success(t('dev_lid_allowed'))
    else if (r?.lid) message.warning(t(`dev_lid_state_${r.lid}`))
  }

  const p = d.power
  const power = !p
    ? { status: 'skipped', text: t('dev_checking') }
    : {
        status: look(alert('battery')),
        text: [p.onBattery ? t('dev_power_battery') : p.hasBattery ? t('dev_power_ac') : t('dev_power_mains'), p.hasBattery && p.percent !== null ? t('dev_battery_percent', { percent: p.percent }) : null].filter(Boolean).join(' — '),
      }
  const disk = d.disk ? { status: look(alert('disk_low')), text: t('dev_disk_free', { free: gb(d.disk.free), total: gb(d.disk.total) }) } : { status: 'skipped', text: t('dev_checking') }
  const lidAsk = ['need_permission', 'declined', 'failed'].includes(d.lid)
  const clock = !d.clock
    ? { status: 'skipped', text: t('dev_checking') }
    : !d.clock.known
      ? { status: 'skipped', text: t('dev_clock_unknown') }
      : alert('clock')
        ? { status: 'warn', text: t(d.clock.offset > 0 ? 'dev_clock_off_ahead' : 'dev_clock_off_behind', alert('clock').p) }
        : { status: 'ok', text: t('dev_clock_ok') }
  const rows = [
    ['power', power],
    ['disk', disk],
    ['sleep', { status: d.sleep === 'on' ? 'ok' : 'skipped', text: t(d.sleep === 'on' ? 'dev_sleep_on' : 'dev_sleep_off') }],
    ['screen', { status: d.screen ? 'ok' : 'skipped', text: t(d.screen ? 'dev_screen_on' : 'dev_screen_off') }],
    [
      'lid',
      {
        status: d.lid === 'on' ? 'ok' : lidAsk ? 'warn' : 'skipped',
        text: t(`dev_lid_state_${d.lid}`),
        action: lidAsk && (
          <Button size="small" icon={<UnlockOutlined />} loading={busy === 'lid'} onClick={allowLid}>
            {d.lid === 'failed' ? t('try_again') : t('dev_lid_allow')}
          </Button>
        ),
      },
    ],
    ...(isWin ? [['updates', d.updates === null ? { status: 'skipped', text: t('dev_checking') } : { status: d.updates ? 'warn' : 'ok', text: t(d.updates ? 'dev_updates_pending' : 'dev_updates_none') }]] : []),
    ['clock', clock],
  ]

  return (
    <Card
      title={t('dev_title')}
      size="small"
      extra={
        <Button size="small" icon={<ReloadOutlined />} loading={busy === 'check'} onClick={check}>
          {t('dev_check')}
        </Button>
      }
    >
      <div className="device">
        {rows.map(([id, row]) => (
          <div key={id} className="device-row">
            <StepIcon status={row.status} />
            <span className="device-label">{t(`dev_${id}`)}</span>
            <span className="device-value">{row.text}</span>
            {row.action}
          </div>
        ))}
      </div>
      {d.checkedAt && <div className="muted small device-time">{t('dev_checked_at', { time: formatTime(d.checkedAt, lang) })}</div>}
    </Card>
  )
}

/** A new version, or one being installed: shown on top, the Maintenance tab has the rest. */
function UpdateBanner() {
  const { t, state, setTab } = useLauncher()
  const u = state.update
  if (!u) return null
  const view = (
    <Button size="small" onClick={() => setTab('maintenance')}>
      {t('upd_view')}
    </Button>
  )
  if (u.busy) return <Alert type="info" showIcon icon={<LoadingOutlined />} message={t('upd_installing', { version: u.install?.version || '' })} action={view} />
  if (!u.available || u.gitCopy) return null
  return <Alert type="info" showIcon icon={<CloudDownloadOutlined />} message={t('upd_available', { version: u.latest.version })} action={view} />
}

/** First-time setup (replaces setup.bat): the database details, then a normal start. */
function SetupCard() {
  const { t, message } = useLauncher()
  const [form] = Form.useForm()
  const [test, setTest] = useState(null)
  const [busy, setBusy] = useState(false)
  const DEFAULT_DB = { host: '127.0.0.1', port: '3306', database: 'equipment_repo', username: 'root', password: '' }

  const testServer = async () => {
    setTest({ busy: true })
    setTest(await launcher.testDb({ ...form.getFieldsValue(), serverOnly: true }))
  }
  const run = async () => {
    const db = await form.validateFields()
    setBusy(true)
    const r = await launcher.setup(db)
    setBusy(false)
    if (r?.ok) message.success(t('setup_started'))
    else message.error(t('error'))
  }

  return (
    <Card className="hero" title={t('setup_title')}>
      <Typography.Paragraph>{t('setup_intro')}</Typography.Paragraph>
      <Form form={form} layout="vertical" initialValues={DEFAULT_DB} requiredMark={false}>
        <div className="form-grid">
          <Form.Item name="host" label={t('set_db_host')} rules={[{ required: true }]}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name="port" label={t('set_db_port')} rules={[{ required: true }]}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name="database" label={t('set_db_name')} rules={[{ required: true, pattern: /^[\w$]+$/ }]}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name="username" label={t('set_db_user')} rules={[{ required: true }]}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name="password" label={t('set_db_password')}>
            <Input.Password dir="ltr" autoComplete="new-password" />
          </Form.Item>
        </div>
      </Form>
      <Typography.Paragraph type="secondary" className="small">
        {t('setup_db_hint')}
      </Typography.Paragraph>
      <Space wrap>
        <Button type="primary" size="large" icon={<PlayCircleFilled />} loading={busy} onClick={run}>
          {t('setup_run')}
        </Button>
        <Button icon={<ApiOutlined />} loading={test?.busy} onClick={testServer}>
          {t('setup_test')}
        </Button>
        {test && !test.busy && (test.ok ? <span className="c-ok">{t('setup_test_ok')}</span> : <span className="c-error">{t('setup_test_fail', { message: test.message || test.reason || '' })}</span>)}
      </Space>
    </Card>
  )
}

export default function StatusTab() {
  const { t, lang, state, withPin, stop, quit } = useLauncher()
  const { phase, parts, steps, notices, info } = state
  const [picked, setPicked] = useState(null)
  const network = picked ?? (state.settings.network || info.suggested || '')
  const look = PHASE_LOOK[phase] || 'off'
  const up = ['running', 'problem'].includes(phase)
  const busy = ['starting', 'stopping'].includes(phase)

  if (state.needsSetup && !['starting', 'running', 'problem'].includes(phase)) {
    return (
      <div className="status-grid">
        <SetupCard />
      </div>
    )
  }

  if (phase === 'no_root') {
    return (
      <Card className="hero hero-error">
        <Typography.Title level={3}>{t('phase_no_root')}</Typography.Title>
        <Typography.Paragraph>{t('phase_hint_no_root')}</Typography.Paragraph>
        <Button type="primary" icon={<FolderOpenOutlined />} onClick={() => launcher.pickRoot()}>
          {t('pick_root')}
        </Button>
      </Card>
    )
  }

  return (
    <div className="status-grid">
      <Card className={`hero hero-${look}`}>
        <div className="hero-row">
          <div className="hero-state">
            <span className={`dot dot-${look}`} />
            <div>
              <div className="hero-title">{t(`phase_${phase}`)}</div>
              {state.startedAt && up && <div className="hero-sub">{t('since', { time: formatTime(state.startedAt, lang, true) })}</div>}
              {phase === 'failed' && <div className="hero-sub">{t('phase_hint_failed')}</div>}
              {phase === 'problem' && <div className="hero-sub">{t('phase_hint_problem')}</div>}
            </div>
          </div>
          <Space wrap>
            {up || phase === 'stopping' ? (
              <Button size="large" danger icon={<PoweroffOutlined />} loading={phase === 'stopping'} onClick={stop}>
                {t('stop')}
              </Button>
            ) : (
              <Button size="large" type="primary" icon={<PlayCircleFilled />} loading={phase === 'starting'} onClick={() => launcher.start(network || undefined)}>
                {t('start')}
              </Button>
            )}
            <Button size="large" icon={<ExportOutlined />} disabled={!up} onClick={() => launcher.openSystem()}>
              {t('open_system')}
            </Button>
            {state.settings.printStation && (
              <Button size="large" icon={<PrinterOutlined />} disabled={!up} onClick={() => launcher.openStation()}>
                {t('open_station')}
              </Button>
            )}
          </Space>
        </div>
        <NetworkPick value={network} onChange={setPicked} up={up} />
      </Card>

      <UpdateBanner />

      <DeviceAlerts />

      {info.phoneUrl && (
        <Card title={t('addresses')} size="small" className="addresses">
          <div className="addr-row">
            <span className="addr-label">{t('addr_phones')}</span>
            <Copyable text={info.phoneUrl} />
          </div>
          {info.openUrl && (
            <div className="addr-row">
              <span className="addr-label">{t('addr_here')}</span>
              <Copyable text={info.openUrl} />
            </div>
          )}
          {info.ip && (
            <div className="addr-row">
              <span className="addr-label">{t('addr_ip')}</span>
              <bdi className="mono">{info.ip}</bdi>
              <span className="muted"> — {t('addr_ip_hint', { host: 'repo.local' })}</span>
            </div>
          )}
          {info.qr && (
            <div className="addr-row">
              <span className="addr-label">{t('addr_qr')}</span>
              <bdi className="mono">{info.qr}</bdi>
            </div>
          )}
          {up && (
            <div className="qr-row">
              <BigQr value={info.phoneUrl} label={t('qr_open')} hint={t('qr_open_hint')} />
              {info.certUrl && <BigQr value={info.certUrl} label={t('qr_cert')} hint={t('qr_cert_hint')} />}
            </div>
          )}
        </Card>
      )}

      <Card title={t('parts')} size="small">
        <div className="parts">
          {['mysql', 'apache', 'app', 'station'].map((p) => {
            const part = parts[p] || { status: 'stopped' }
            const errorText = part.status === 'failed' && part.error ? (part.error === 'gave_up' ? t('pe_gave_up') : t(`pe_${part.error}`) !== `pe_${part.error}` ? t(`pe_${part.error}`) : null) : null
            return (
              <div key={p} className={`part part-${part.status}`}>
                <div className="part-head">
                  <span className="part-name">{t(`part_${p}`)}</span>
                  <Tag color={PART_COLOR[part.status] || 'default'}>{t(`ps_${part.status}`)}</Tag>
                </div>
                {part.restarts > 0 && <div className="muted small">{t('restarts_n', { n: part.restarts })}</div>}
                {part.note === 'kept' && <div className="muted small">{t('part_note_kept')}</div>}
                {part.note === 'service' && <div className="muted small">{t('part_note_service')}</div>}
                {errorText && <div className="part-error">{errorText}</div>}
                {part.status === 'failed' && up && (
                  <Button size="small" icon={<RedoOutlined />} onClick={() => launcher.retry(p)}>
                    {t('try_again')}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      <DeviceCard />

      {notices.length > 0 && (
        <Card title={t('notices')} size="small">
          <Space direction="vertical" style={{ width: '100%' }}>
            {notices.map((n, i) => (
              <Alert key={i} showIcon type={n.level === 'ok' ? 'success' : n.level === 'error' ? 'error' : n.level === 'warn' ? 'warning' : 'info'} message={t(n.k, n.p)} />
            ))}
          </Space>
        </Card>
      )}

      <Card title={t('steps')} size="small">
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.id} className={`step step-${s.status}`}>
              <StepIcon status={s.status} />
              <div>
                <div className="step-name">{t(`step_${s.id}`)}</div>
                {s.k && <div className="step-text">{t(s.k, s.p)}</div>}
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <div className="footer-actions">
        <Button type="link" danger disabled={busy} onClick={quit}>
          {t('quit')}
        </Button>
        <Button type="link" onClick={() => withPin('root', (pin) => launcher.pickRoot(pin))}>
          {t('pick_root')}
        </Button>
        <span className="muted small mono">{state.root}</span>
      </div>
    </div>
  )
}
