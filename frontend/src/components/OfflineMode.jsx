import { useEffect, useState } from 'react'
import { Alert, App, Button, Card, Switch, Typography } from 'antd'
import { DisconnectOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons'
import api, { errorKey } from '../api'
import { useLang } from '../i18n'
import { isOffline, readOfflineMeta, readPhotosChoice, setOfflineState, staleCopyRevision, useOfflineState } from '../offline'

const within = (ms, promise) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms, null))])

/**
 * "Work offline" turned on and off by hand: while it is on, the phone never asks the server (sw.js).
 * `turnOn(update)`: when the server is there and the copy is out of date, offers `update` first.
 */
export function useOfflineMode() {
  const { t } = useLang()
  const { message, modal } = App.useApp()
  const { manual } = useOfflineState()
  const [busy, setBusy] = useState(false)

  const set = async (value) => {
    const { data } = await api.post('/offline/mode', { manual: value })
    return data
  }

  const turnOn = async (update) => {
    setBusy(true)
    try {
      if (!(await readOfflineMeta())) return message.warning(t('offline_mode_no_copy'))
      if (update && !isOffline() && (await within(1500, staleCopyRevision()))) {
        const first = await new Promise((resolve) => {
          modal.confirm({
            title: t('offline_mode_stale'),
            content: t('offline_mode_stale_body'),
            okText: t('offline_mode_update_first'),
            cancelText: t('offline_mode_as_is'),
            onOk: () => resolve(true),
            onCancel: () => resolve(false),
          })
        })
        if (first && !(await update(readPhotosChoice()))) return null
      }
      await set(true)
      setOfflineState({ offline: true, manual: true })
      return message.success(t('offline_mode_on_ok'))
    } catch (e) {
      return message.error(t(errorKey(e) === 'offline_no_data' ? 'offline_mode_no_copy' : 'error'))
    } finally {
      setBusy(false)
    }
  }

  const turnOff = async () => {
    setBusy(true)
    try {
      const { server } = await set(false)
      const { data } = await api.get('/offline/status')
      if (!server) message.warning(t('offline_mode_no_server'))
      // With changes waiting, OfflineBanner offers to sync them
      else if (!data.changes) window.location.reload()
    } catch {
      message.error(t('error'))
    } finally {
      setBusy(false)
    }
  }

  return { manual, busy, turnOn, turnOff }
}

/** The switch, and how fast this phone works from its copy. */
export function OfflineModeCard({ update }) {
  const { t } = useLang()
  const { manual, busy, turnOn, turnOff } = useOfflineMode()
  const [speed, setSpeed] = useState(null)
  const [testing, setTesting] = useState(false)

  // The state comes with the first answer of the worker
  useEffect(() => {
    api.get('/offline/status').then(({ data }) => data.manual && setOfflineState({ offline: true, manual: true })).catch(() => {})
  }, [])

  const test = async () => {
    setTesting(true)
    try {
      setSpeed((await api.get('/offline/speed')).data)
    } catch {
      setSpeed(null)
    } finally {
      setTesting(false)
    }
  }

  return (
    <Card style={{ marginBottom: 16 }}>
      <div className="offline-mode">
        <div>
          <Typography.Text strong>
            <DisconnectOutlined /> {t('offline_mode')}
          </Typography.Text>
          <div>
            <Typography.Text type="secondary">{t(manual ? 'offline_mode_on_hint' : 'offline_mode_hint')}</Typography.Text>
          </div>
        </div>
        <Switch checked={manual} loading={busy} onChange={(on) => (on ? turnOn(update) : turnOff())} aria-label={t('offline_mode')} />
      </div>
      <Button size="small" type="link" icon={<ThunderboltOutlined />} loading={testing} onClick={test} style={{ paddingInline: 0, marginTop: 8 }}>
        {t('offline_speed')}
      </Button>
      {speed && <div className="offline-hint">{t('offline_speed_result', speed)}</div>}
    </Card>
  )
}

/** The server was gone and is back: the page on screen is from the copy until it is opened again. */
export function ServerBackNotice({ onClose }) {
  const { t } = useLang()
  return (
    <Alert
      banner
      type="success"
      className="offline-banner"
      title={t('offline_server_back')}
      closable={{ onClose }}
      action={
        <Button size="small" type="primary" icon={<ReloadOutlined />} onClick={() => window.location.reload()}>
          {t('offline_show_latest')}
        </Button>
      }
    />
  )
}
