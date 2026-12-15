import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { App as AntApp, Button, ConfigProvider, Input, Modal, Tabs, Typography } from 'antd'
import { GlobalOutlined, LockOutlined } from '@ant-design/icons'
import { translate } from './i18n.js'
import StatusTab from './components/StatusTab.jsx'
import LogsTab from './components/LogsTab.jsx'
import SettingsTab from './components/SettingsTab.jsx'
import NetworkTab from './components/NetworkTab.jsx'
import ServersTab from './components/ServersTab.jsx'
import MaintenanceTab from './components/MaintenanceTab.jsx'

const launcher = window.launcher
const MAX_LOGS = 3000

const Ctx = createContext(null)
/** The language, the launcher's state, and asking for the launcher's PIN. */
export const useLauncher = () => useContext(Ctx)

const PIN_RULE = /^\d{4,8}$/

/**
 * Runs a protected action: without a PIN first (still unlocked from a PIN a moment ago), then
 * asks for one. With no PIN made yet, it is made first, then the action goes on. `action(pin)`
 * resolves to the launcher's answer ({ ok, reason }). `create()` opens the window that makes
 * the PIN (at the first open, and from the settings).
 */
function usePinPrompt(t) {
  const [prompt, setPrompt] = useState(null)
  const [creating, setCreating] = useState(null)
  const run = useCallback(async (purpose, action) => {
    const first = await action(undefined)
    if (first?.reason === 'no_pin') {
      const made = await new Promise((resolve) => setCreating({ first: true, resolve }))
      return made ? action(undefined) : { ok: false, reason: 'canceled' }
    }
    if (first?.reason !== 'need_pin') return first
    return new Promise((resolve) => setPrompt({ purpose, action, resolve }))
  }, [])
  const create = useCallback(() => new Promise((resolve) => setCreating({ first: false, resolve })), [])
  const modals = (
    <>
      {prompt && (
        <PinModal
          t={t}
          prompt={prompt}
          onDone={(r) => {
            setPrompt(null)
            prompt.resolve(r)
          }}
        />
      )}
      {creating && (
        <CreatePinModal
          t={t}
          first={creating.first}
          onDone={(made) => {
            setCreating(null)
            creating.resolve(made)
          }}
        />
      )}
    </>
  )
  return [run, create, modals]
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
    setError(r?.reason === 'locked' ? t('pin_locked', { seconds: r.seconds }) : t('pin_wrong_short'))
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
        maxLength={8}
        status={error ? 'error' : undefined}
        onChange={(e) => {
          setPin(e.target.value.replace(/\D/g, ''))
          setError(null)
        }}
        onPressEnter={submit}
        className="pin-input"
      />
      {error && <div className="pin-error">{error}</div>}
    </Modal>
  )
}

/** Makes the launcher's PIN: typed twice. `first`: asked because an action needs it. */
function CreatePinModal({ t, first, onDone }) {
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy) return
    if (!PIN_RULE.test(pin)) return setError(t('pin_rule'))
    if (pin !== again) return setError(t('pin_mismatch'))
    setBusy(true)
    const r = await launcher.pinCreate(pin)
    setBusy(false)
    if (r?.ok || r?.reason === 'already') return onDone(!!r.ok)
    setError(r?.reason === 'bad_pin' ? t('pin_rule') : t('error'))
  }
  const digits = (set) => (e) => {
    set(e.target.value.replace(/\D/g, ''))
    setError(null)
  }
  return (
    <Modal
      open
      title={<span><LockOutlined /> {t('pin_create_title')}</span>}
      okText={t('pin_create')}
      cancelText={first ? t('cancel') : t('pin_later')}
      confirmLoading={busy}
      onOk={submit}
      onCancel={() => onDone(false)}
      width={420}
      destroyOnHidden
    >
      {first && <Typography.Paragraph strong>{t('pin_create_first')}</Typography.Paragraph>}
      <Typography.Paragraph>{t('pin_create_intro')}</Typography.Paragraph>
      <div className="pin-fields">
        <label>
          <span>{t('pin_new')}</span>
          <Input.Password autoFocus value={pin} inputMode="numeric" maxLength={8} onChange={digits(setPin)} onPressEnter={submit} className="pin-input" />
        </label>
        <label>
          <span>{t('pin_repeat')}</span>
          <Input.Password value={again} inputMode="numeric" maxLength={8} onChange={digits(setAgain)} onPressEnter={submit} className="pin-input" />
        </label>
      </div>
      <Typography.Text type="secondary" className="small">{t('pin_rule')}</Typography.Text>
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
  const [withPin, createPin, pinModals] = usePinPrompt(t)
  const askedForPin = useRef(false)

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

  // The first time the launcher opens (or after the PIN file was deleted): make its PIN
  const noPin = !!state?.root && state.settings.hasPin === false
  useEffect(() => {
    if (!noPin || askedForPin.current) return
    askedForPin.current = true
    createPin().then((made) => made && message.success(t('pin_created_ok')))
  }, [noPin, createPin, message, t])

  const value = useMemo(() => ({ t, lang, state, logs, withPin, createPin, stop, quit, message, setTab }), [t, lang, state, logs, withPin, createPin, stop, quit, message])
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
            { key: 'servers', label: t('tab_servers'), children: tab === 'servers' ? <ServersTab /> : null },
            { key: 'network', label: t('tab_network'), children: tab === 'network' ? <NetworkTab /> : null },
            { key: 'logs', label: t('tab_logs'), children: <LogsTab /> },
            { key: 'maintenance', label: t('tab_maintenance'), children: tab === 'maintenance' ? <MaintenanceTab /> : null },
            { key: 'settings', label: t('tab_settings'), children: <SettingsTab active={tab === 'settings'} /> },
          ]}
        />
      </div>
      {pinModals}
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
