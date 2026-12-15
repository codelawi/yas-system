import { Alert, Card, Table, Tag, Typography } from 'antd'
import { DesktopOutlined, LaptopOutlined, MobileOutlined } from '@ant-design/icons'
import { useLauncher } from '../App.jsx'
import { formatTime } from './StatusTab.jsx'

const STATE_COLOR = { free: 'success', busy: 'warning', starting: 'default' }

/** The name given to the device in the system, else its person, else what it is. */
function DeviceName({ device }) {
  const { t } = useLauncher()
  if (!device) return null
  const Icon = device.local ? DesktopOutlined : ['iPhone', 'iPad', 'Android'].includes(device.kind) ? MobileOutlined : LaptopOutlined
  const text = device.name || (device.local ? t('srv_this_pc') : device.user || device.kind || t('srv_unknown'))
  return (
    <span>
      <Icon /> <bdi>{text}</bdi>
      {!device.local && !device.user && !device.name && <bdi className="mono small muted srv-ip">{device.key}</bdi>}
    </span>
  )
}

function Stat({ label, value, hint }) {
  return (
    <Card size="small">
      <div className="muted small">{label}</div>
      <div className="srv-stat-value">{value}</div>
      {hint && <div className="muted small">{hint}</div>}
    </Card>
  )
}

/** The system's servers, the devices connected, and which server answers which device. */
export default function ServersTab() {
  const { t, lang, state } = useLauncher()
  const pool = state.servers
  if (!pool) return <Alert type="info" showIcon message={t('srv_off')} />
  const device = (key) => pool.devices.find((d) => d.key === key)
  const minute = t('srv_last_minute', { n: pool.perMinute })

  return (
    <div className="settings">
      <Alert type="info" showIcon message={t('srv_intro', { max: pool.max })} />
      <div className="srv-stats">
        <Stat label={t('srv_running')} value={pool.servers.length} />
        <Stat label={t('srv_busy_now')} value={pool.servers.filter((s) => s.state === 'busy').length} />
        <Stat label={t('srv_devices_active')} value={pool.devices.filter((d) => d.active).length} />
        <Stat label={t('srv_waiting')} value={pool.waiting} />
        <Stat label={t('srv_wait')} value={t('srv_ms', { n: pool.averageWait })} hint={minute} />
        <Stat label={t('srv_work')} value={t('srv_ms', { n: pool.averageWork })} hint={minute} />
      </div>
      <Card size="small" title={t('srv_title')}>
        <div className="srv-grid">
          {pool.servers.map((s) => {
            const shown = device(s.device || s.last)
            return (
              <div key={s.id} className={`srv-box srv-box-${s.state}`}>
                <div className="srv-box-head">
                  <span>{t('srv_name', { id: s.id })}</span>
                  <Tag color={STATE_COLOR[s.state]}>{t(`srv_${s.state}`)}</Tag>
                </div>
                {shown ? (
                  <div>
                    <div className="muted small">{t(s.device ? 'srv_serves' : 'srv_last')}</div>
                    <DeviceName device={shown} />
                  </div>
                ) : (
                  <div className="muted small">{t('srv_none')}</div>
                )}
                <div className="muted small">{t('srv_served', { n: s.served })}</div>
              </div>
            )
          })}
        </div>
      </Card>
      <Card size="small" title={t('srv_devices')}>
        <Table
          size="small"
          rowKey="key"
          pagination={false}
          scroll={{ x: 'max-content' }}
          dataSource={pool.devices}
          locale={{ emptyText: t('srv_no_devices') }}
          columns={[
            { title: t('srv_device'), key: 'device', render: (_, d) => <DeviceName device={d} /> },
            { title: t('srv_user'), dataIndex: 'user', render: (v) => v || '—' },
            { title: t('srv_address'), key: 'ip', render: (_, d) => (d.local ? '—' : <bdi className="mono">{d.key}</bdi>) },
            { title: t('srv_server'), dataIndex: 'server', render: (v) => (v ? t('srv_name', { id: v }) : '—') },
            { title: t('srv_requests'), dataIndex: 'requests' },
            { title: t('srv_seen'), dataIndex: 'lastAt', render: (v) => formatTime(v, lang) },
            { title: '', key: 'active', render: (_, d) => <Tag color={d.active ? 'success' : 'default'}>{t(d.active ? 'srv_active' : 'srv_away')}</Tag> },
          ]}
        />
        <Typography.Text type="secondary" className="small">{t('srv_active_hint')}</Typography.Text>
      </Card>
    </div>
  )
}
