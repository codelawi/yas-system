import { useEffect, useState } from 'react'
import { Alert, Button, Card, Empty, Input, Radio, Space, Switch, Tag, Typography } from 'antd'
import { ApiOutlined, CheckCircleFilled, GlobalOutlined, MobileOutlined, ReloadOutlined, SaveOutlined, WifiOutlined } from '@ant-design/icons'
import { useLauncher } from '../App.jsx'
import { BigQr, Copyable } from './StatusTab.jsx'

const launcher = window.launcher

const KIND_ICON = { wifi: <WifiOutlined />, hotspot: <WifiOutlined />, phone: <MobileOutlined />, ethernet: <ApiOutlined />, other: <GlobalOutlined /> }

/** The text phones read from a Wi-Fi QR code (join this network). */
const wifiQr = (ssid, password) => {
  const esc = (v) => String(v).replace(/([\\;,:"])/g, '\\$1')
  return `WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;`
}

function Networks() {
  const { t, state, withPin, message } = useLauncher()
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = () => launcher.networks().then(setData)
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once; the button reloads
  }, [])
  // The launcher noticed a change: look again
  const key = (state.info.networks || []).map((n) => n.ip).join(',')
  useEffect(() => {
    if (data) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the addresses change
  }, [key])

  if (!data) return null
  const choose = async (network) => {
    setBusy(true)
    const r = await withPin('settings', (pin) => launcher.saveSettings({ patch: { network } }, pin))
    setBusy(false)
    if (r?.ok) {
      message.success(t('set_saved'))
      load()
    }
  }
  const missing = data.chosen && !data.list.some((n) => n.id === data.chosen)

  return (
    <Card
      size="small"
      title={t('net_title')}
      extra={<Button size="small" icon={<ReloadOutlined />} onClick={load}>{t('refresh')}</Button>}
    >
      <Typography.Paragraph type="secondary">{t('net_choose_hint')}</Typography.Paragraph>
      {missing && <Alert type="warning" showIcon className="net-missing" message={t('net_chosen_missing', { name: data.chosen })} />}
      <Radio.Group value={data.chosen} onChange={(e) => choose(e.target.value)} disabled={busy} className="net-list">
        <Radio value="" className="net-item">
          <span className="net-name">{t('net_all')}</span>
          <span className="muted small"> — {t('net_all_hint')}</span>
        </Radio>
        {data.list.map((n) => (
          <Radio key={`${n.id}-${n.ip}`} value={n.id} className="net-item">
            <span className="net-icon">{KIND_ICON[n.kind] || KIND_ICON.other}</span>
            <span className="net-name">{n.name}</span>
            <span className="muted small"> ({t(`net_kind_${n.kind}`)})</span>
            <bdi className="mono net-ip">{n.ip}</bdi>
            {data.main?.ip === n.ip && <Tag color="blue">{t('net_main_tag')}</Tag>}
          </Radio>
        ))}
      </Radio.Group>
      {!data.list.length && <Empty description={t('net_none')} />}
    </Card>
  )
}

function NameCard() {
  const { t, state } = useLauncher()
  const running = ['running', 'problem'].includes(state.phase)
  const announced = running && state.info.nameAnnounced
  return (
    <Card size="small" title={t('name_title')}>
      <Space direction="vertical">
        <span>
          {announced ? <CheckCircleFilled className="c-ok" /> : <GlobalOutlined className="c-off" />}{' '}
          <bdi className="mono">repo.local</bdi> — {announced ? t('name_status_on') : t('name_status_off')}
        </span>
        <Typography.Text type="secondary">{t('name_hint')}</Typography.Text>
        {state.info.pcName && <Typography.Text type="secondary" className="small">{t('name_pc', { name: state.info.pcName })}</Typography.Text>}
      </Space>
    </Card>
  )
}

function Hotspot() {
  const { t, state, withPin, message } = useLauncher()
  const [hs, setHs] = useState(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState(null)

  const load = () => launcher.hotspot().then(setHs)
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once; actions reload it
  }, [])
  if (!hs) return null
  if (!hs.supported) {
    return (
      <Card size="small" title={t('hs_title')}>
        <Typography.Text type="secondary">{t('hs_windows_only')}</Typography.Text>
      </Card>
    )
  }

  const on = hs.state === 'On'
  const turn = async (want) => {
    setBusy(true)
    const r = await withPin('hotspot_off', (pin) => launcher.hotspotSet(want, pin))
    setBusy(false)
    if (r?.ok) message.success(want ? t('hs_on_ok') : t('hs_off_ok'))
    else if (r && r.reason !== 'canceled') message.error(t(`hotspot_${r.error || 'failed'}`, { status: r.result || r.error || '', message: r.message || '' }))
    load()
  }
  const save = async (patch) => {
    setBusy(true)
    const r = await withPin('settings', (pin) => launcher.saveSettings({ patch }, pin))
    setBusy(false)
    if (r?.ok) {
      message.success(t('set_saved'))
      setEdit(null)
      load()
    }
  }
  const ssid = hs.ssid || 'repo'
  const password = hs.password

  return (
    <Card size="small" title={t('hs_title')}>
      <div className="hotspot">
        <div className="hotspot-info">
          <div className="addr-row">
            <span className="addr-label">{t('hs_state')}</span>
            {hs.error ? <Tag color="error">{t(`hotspot_${hs.error}`, { status: '', message: hs.message || '' })}</Tag> : <Tag color={on ? 'success' : 'default'}>{t(`hs_state_${hs.state || 'Unknown'}`)}</Tag>}
            {on && <span className="muted small">{t('hs_clients', { n: hs.clients ?? 0 })}</span>}
          </div>
          {hs.shares && <div className="addr-row"><span className="addr-label">{t('hs_shares')}</span><span>{hs.shares}</span></div>}
          {edit ? (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Input addonBefore={t('hs_ssid')} value={edit.hotspotSsid} maxLength={32} dir="ltr" onChange={(e) => setEdit({ ...edit, hotspotSsid: e.target.value })} />
              <Input addonBefore={t('hs_password')} value={edit.hotspotPassword} maxLength={63} dir="ltr" onChange={(e) => setEdit({ ...edit, hotspotPassword: e.target.value })} status={edit.hotspotPassword.length < 8 ? 'error' : undefined} />
              <Typography.Text type="secondary" className="small">{t('hs_password_rule')}</Typography.Text>
              <Space>
                <Button type="primary" icon={<SaveOutlined />} loading={busy} disabled={!edit.hotspotSsid || edit.hotspotPassword.length < 8} onClick={() => save(edit)}>
                  {t('save')}
                </Button>
                <Button onClick={() => setEdit(null)}>{t('cancel')}</Button>
              </Space>
            </Space>
          ) : (
            <>
              <div className="addr-row">
                <span className="addr-label">{t('hs_ssid')}</span>
                <Copyable text={ssid} />
              </div>
              <div className="addr-row">
                <span className="addr-label">{t('hs_password')}</span>
                {password ? <Copyable text={password} /> : <span className="muted">{t('hs_password_later')}</span>}
              </div>
              <Button size="small" type="link" className="link-button" onClick={() => setEdit({ hotspotSsid: ssid, hotspotPassword: password || '' })}>
                {t('hs_edit')}
              </Button>
            </>
          )}
          <div className="toggle-row">
            <Switch checked={state.settings.hotspotOnStart} loading={busy} onChange={(v) => save({ hotspotOnStart: v })} />
            <span>
              <span>{t('hs_on_start')}</span>
              <span className="toggle-hint">{t('hs_on_start_hint')}</span>
            </span>
          </div>
          <Space wrap>
            {on ? (
              <Button danger loading={busy} onClick={() => turn(false)}>{t('hs_turn_off')}</Button>
            ) : (
              <Button type="primary" icon={<WifiOutlined />} loading={busy} onClick={() => turn(true)}>{t('hs_turn_on')}</Button>
            )}
            <Button icon={<ReloadOutlined />} onClick={load}>{t('refresh')}</Button>
          </Space>
          <Typography.Paragraph type="secondary" className="small hotspot-note">{t('hs_note')}</Typography.Paragraph>
        </div>
        {password && <BigQr value={wifiQr(ssid, password)} label={t('hs_qr')} hint={t('hs_qr_hint')} />}
      </div>
    </Card>
  )
}

export default function NetworkTab() {
  return (
    <div className="settings">
      <Networks />
      <NameCard />
      <Hotspot />
    </div>
  )
}
