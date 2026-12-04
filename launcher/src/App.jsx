import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { App as AntApp, Button, ConfigProvider, Input, Modal, Tabs, Typography } from 'antd'
import { GlobalOutlined, LockOutlined } from '@ant-design/icons'
import { translate } from './i18n.js'
import StatusTab from './components/StatusTab.jsx'
import LogsTab from './components/LogsTab.jsx'
import SettingsTab from './components/SettingsTab.jsx'
import NetworkTab from './components/NetworkTab.jsx'
import MaintenanceTab from './components/MaintenanceTab.jsx'

const launcher = window.launcher
const MAX_LOGS = 3000

const Ctx = createContext(null)
/** The language, the launcher's state, and asking for the admin PIN. */
export const useLauncher = () => useContext(Ctx)

/**
 * Runs an admin action: without a PIN first (still unlocked from a PIN a moment ago), then
 * asks for one. `action(pin)` resolves to the launcher's answer ({ ok, reason }).
 */
function usePinPrompt(t) {
  const [prompt, setPrompt] = useState(null)
  const run = useCallback(
    async (purpose, action) => {
      const first = await action(undefined)
      if (first?.reason !== 'need_pin') return first
      return new Promise((resolve) => setPrompt({ purpose, action, resolve }))
    },
    [],
  )
  const modal = prompt && <PinModal t={t} prompt={prompt} onDone={(r) => { setPrompt(null); prompt.resolve(r) }} />
  return [run, modal]
}

function PinModal({ t, prompt, onDone }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!pin.trim() || busy) return
    setBusy(true)
    const r = await prompt.action(pin.trim())
    setBusy(false)
    if (r?.ok) return onDone(r)
    setPin('')
    setError(r?.reason === 'not_admin' ? t('pin_not_admin') : r?.reason === 'locked' ? t('pin_locked', { seconds: r.seconds }) : t('pin_wrong_short'))
  }
  return (
    <Modal
      open
      title={<span><LockOutlined /> {t('pin_title')}</span>}
      okText={t('confirm')}
      cancelText={t('cancel')}
      confirmLoading={busy}
      onOk={submit}
      onCancel={() => onDone({ ok: false, reason: 'canceled' })}
      width={380}
      destroyOnHidden
    >
      <Typography.Paragraph>{t(`pin_for_${prompt.purpose}`)}</Typography.Paragraph>
      <Input.Password
        autoFocus
        value={pin}
        inputMode="numeric"
        maxLength={20}
        status={error ? 'error' : undefined}
        onChange={(e) => {
          setPin(e.target.value)
          setError(null)
        }}
        onPressEnter={submit}
        className="pin-input"
      />
      {error && <div className="pin-error">{error}</div>}
    </Modal>
  )
}

function Shell() {
  const { message } = AntApp.useApp()
  const [state, setState] = useState(null)
  const [logs, setLogs] = useState([])
  const [tab, setTab] = useState('status')
  const lang = state?.settings?.lang || 'ar'
  const t = useCallback((key, params) => translate(lang, key, params), [lang])
  const [withPin, pinModal] = usePinPrompt(t)

  useEffect(() => {
    launcher.state().then(setState)
    launcher.logs().then((l) => setLogs(l.slice(-MAX_LOGS)))
    const offState = launcher.onState(setState)
    const offLogs = launcher.onLogs((batch) => setLogs((l) => [...l, ...batch].slice(-MAX_LOGS)))
    return () => {
      offState()
      offLogs()
    }
  }, [])

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
    document.title = translate(lang, 'app_title')
  }, [lang])

  const stop = useCallback(async () => {
    const r = await withPin('stop', (pin) => launcher.stop(pin))
    if (r?.ok === false && r.reason === 'error') message.error(t('error'))
  }, [withPin, message, t])

  const quit = useCallback(() => withPin('quit', (pin) => launcher.quit(pin)), [withPin])

  // The icon next to the clock asks for Stop / Quit here (they need the PIN)
  const asked = useRef({ stop, quit })
  asked.current = { stop, quit }
  useEffect(() => launcher.onAsk((action) => asked.current[action]?.()), [])

  const value = useMemo(() => ({ t, lang, state, logs, withPin, stop, quit, message, setTab }), [t, lang, state, logs, withPin, stop, quit, message])
  if (!state) return null

  return (
    <Ctx.Provider value={value}>
      <div className="shell">
        <header className="topbar">
          <div className="brand">
            <img src="./icon.png" alt="" />
            <div>
              <div className="brand-title">{t('app_title')}</div>
              <div className="brand-sub">v{state.version}</div>
            </div>
          </div>
          <Button type="text" icon={<GlobalOutlined />} onClick={() => launcher.setLang(lang === 'ar' ? 'en' : 'ar')}>
            {t('lang_switch')}
          </Button>
        </header>
        <Tabs
          activeKey={tab}
          onChange={setTab}
          className="main-tabs"
          items={[
            { key: 'status', label: t('tab_status'), children: <StatusTab /> },
            { key: 'network', label: t('tab_network'), children: tab === 'network' ? <NetworkTab /> : null },
            { key: 'logs', label: t('tab_logs'), children: <LogsTab /> },
            { key: 'maintenance', label: t('tab_maintenance'), children: tab === 'maintenance' ? <MaintenanceTab /> : null },
            { key: 'settings', label: t('tab_settings'), children: <SettingsTab active={tab === 'settings'} /> },
          ]}
        />
      </div>
      {pinModal}
    </Ctx.Provider>
  )
}

export default function Root() {
  const [lang, setLang] = useState(document.documentElement.lang || 'ar')
  useEffect(() => {
    const obs = new MutationObserver(() => setLang(document.documentElement.lang))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => obs.disconnect()
  }, [])
  return (
    <ConfigProvider
      direction={lang === 'ar' ? 'rtl' : 'ltr'}
      theme={{ token: { colorPrimary: '#1d4ed8', borderRadius: 8, fontFamily: "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, Arial, sans-serif", fontSize: lang === 'ar' ? 15 : 14 } }}
    >
      <AntApp>
        <Shell />
      </AntApp>
    </ConfigProvider>
  )
}
