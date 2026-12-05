import { useEffect, useState } from 'react'
import { Alert, Button, Card, Form, Input, InputNumber, Segmented, Select, Space, Switch, Typography } from 'antd'
import { ApiOutlined, KeyOutlined, PrinterOutlined, SaveOutlined, UnlockOutlined } from '@ant-design/icons'
import { useLauncher } from '../App.jsx'

const launcher = window.launcher

/** A switch with its text next to it. */
const Toggle = ({ name, label, hint }) => (
  <label className="toggle-row">
    <Form.Item name={name} valuePropName="checked" noStyle>
      <Switch />
    </Form.Item>
    <span>
      <span>{label}</span>
      {hint && <span className="toggle-hint">{hint}</span>}
    </span>
  </label>
)

const PIN_RULE = /^\d{4,8}$/

/** The launcher's own PIN: made at the first open, changed here (the current one is asked). */
function PinCard() {
  const { t, state, createPin, message } = useLauncher()
  const [form, setForm] = useState({ current: '', next: '', again: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (key) => (e) => {
    setForm({ ...form, [key]: e.target.value.replace(/\D/g, '') })
    setError(null)
  }
  const change = async () => {
    if (!form.current) return setError(t('pin_wrong_short'))
    if (!PIN_RULE.test(form.next)) return setError(t('pin_rule'))
    if (form.next !== form.again) return setError(t('pin_mismatch'))
    setBusy(true)
    const r = await launcher.pinChange(form.current, form.next)
    setBusy(false)
    if (r?.ok) {
      setForm({ current: '', next: '', again: '' })
      return message.success(t('pin_changed_ok'))
    }
    setError(r?.reason === 'locked' ? t('pin_locked', { seconds: r.seconds }) : r?.reason === 'bad_pin' ? t('pin_rule') : r?.reason === 'wrong_pin' ? t('pin_wrong_short') : t('error'))
  }
  const forgot = t('pin_forgot', { file: '\u0000' }).split('\u0000') // the file's path shown left to right
  const field = (key, label) => (
    <label>
      <span>{label}</span>
      <Input.Password value={form[key]} inputMode="numeric" maxLength={8} onChange={set(key)} onPressEnter={change} autoComplete="new-password" />
    </label>
  )

  return (
    <Card size="small" title={<span><KeyOutlined /> {t('pin_title')}</span>}>
      {state.settings.hasPin ? (
        <>
          <div className="pin-change">
            {field('current', t('pin_current'))}
            {field('next', t('pin_new'))}
            {field('again', t('pin_repeat'))}
            <Button type="primary" loading={busy} onClick={change}>
              {t('pin_change')}
            </Button>
          </div>
          {error && <div className="pin-error">{error}</div>}
          <Typography.Paragraph type="secondary" className="small pin-note">
            {t('pin_rule')} {t('pin_for_what')}
          </Typography.Paragraph>
        </>
      ) : (
        <Space direction="vertical">
          <Alert type="warning" showIcon message={t('pin_not_set')} />
          <Button type="primary" icon={<KeyOutlined />} onClick={() => createPin().then((made) => made && message.success(t('pin_created_ok')))}>
            {t('pin_create_title')}
          </Button>
        </Space>
      )}
      <Typography.Paragraph type="secondary" className="small">
        {forgot[0]}
        <bdi className="mono">{state.pinFile}</bdi>
        {forgot[1]}
      </Typography.Paragraph>
    </Card>
  )
}

export default function SettingsTab({ active }) {
  const { t, state, withPin, message } = useLauncher()
  const [form] = Form.useForm()
  const [info, setInfo] = useState(null)
  const [saving, setSaving] = useState(false)
  const [test, setTest] = useState(null)
  const [printers, setPrinters] = useState([])
  const [printing, setPrinting] = useState(false)
  const isWin = state.platform === 'win32'

  const load = () =>
    launcher.settings().then((data) => {
      setInfo(data)
      form.setFieldsValue({ ...data.settings, db: { ...data.db, password: '' } })
    })

  useEffect(() => {
    if (!active) return
    load()
    launcher.printers().then(setPrinters)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the tab is opened
  }, [active])

  if (!info) return null

  const save = async () => {
    const v = await form.validateFields()
    const { db, ...patch } = v
    const dbOut = { ...db, password: db.password ? db.password : null } // empty: unchanged
    setSaving(true)
    const r = await withPin('settings', (pin) => launcher.saveSettings({ patch, db: dbOut }, pin))
    setSaving(false)
    if (r?.ok) {
      message.success(r.restart ? t('set_saved_restart') : t('set_saved'))
      load()
    } else if (r?.reason === 'error') message.error(t('error'))
  }

  const testPrint = async () => {
    setPrinting(true)
    const r = await launcher.testPrint(form.getFieldValue('stationPrinter') || '')
    setPrinting(false)
    if (r?.ok) message.success(t('st_test_sent'))
    else message.error(t('st_test_failed', { reason: r?.reason || '' }))
  }
  const defaultPrinter = printers.find((p) => p.isDefault)

  const testDb = async () => {
    setTest({ busy: true })
    const db = form.getFieldValue('db')
    const r = await launcher.testDb({ ...db, password: db.password || '' })
    setTest(r)
  }

  return (
    <Form form={form} layout="vertical" className="settings" requiredMark={false}>
      <Alert type="info" showIcon icon={<UnlockOutlined />} message={t('set_locked')} className="settings-note" />

      <Card size="small" title={t('set_general')}>
        <Toggle name="openAtLogin" label={t('set_open_at_login')} hint={t('set_open_at_login_hint')} />
        <Toggle name="startOnOpen" label={t('set_start_on_open')} />
        <Form.Item name="lang" label={t('set_language')}>
          <Segmented options={[{ value: 'ar', label: 'العربية' }, { value: 'en', label: 'English' }]} />
        </Form.Item>
      </Card>

      <PinCard />

      <Card size="small" title={t('st_title')}>
        <Toggle name="printStation" label={t('set_print_station')} hint={t('set_print_station_hint')} />
        <Form.Item name="stationPrinter" label={t('st_printer')} extra={printers.length ? t('st_printer_hint') : t('st_no_printers')}>
          <Select
            style={{ maxWidth: 480 }}
            options={[
              { value: '', label: defaultPrinter ? t('st_printer_default_named', { name: defaultPrinter.displayName }) : t('st_printer_default') },
              ...printers.map((p) => ({ value: p.name, label: p.displayName })),
            ]}
          />
        </Form.Item>
        <Button icon={<PrinterOutlined />} loading={printing} disabled={!printers.length} onClick={testPrint}>
          {t('st_test')}
        </Button>
      </Card>

      <Card size="small" title={t('set_device')}>
        <Toggle name="preventSleep" label={t('set_prevent_sleep')} hint={t('set_prevent_sleep_hint')} />
        <Toggle name="keepScreenOn" label={t('set_keep_screen_on')} hint={t('set_keep_screen_on_hint')} />
        <Toggle name="lidNoSleep" label={t('set_lid_no_sleep')} hint={t(isWin ? 'set_lid_no_sleep_hint_win' : 'set_lid_no_sleep_hint_mac')} />
        <Typography.Text type="secondary" className="small">
          {t('set_device_hint')}
        </Typography.Text>
      </Card>

      <Card size="small" title={t('set_db')}>
        <div className="form-grid">
          <Form.Item name={['db', 'host']} label={t('set_db_host')}>
            <Input dir="ltr" placeholder="127.0.0.1" />
          </Form.Item>
          <Form.Item name={['db', 'port']} label={t('set_db_port')}>
            <Input dir="ltr" placeholder="3306" />
          </Form.Item>
          <Form.Item name={['db', 'database']} label={t('set_db_name')}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name={['db', 'username']} label={t('set_db_user')}>
            <Input dir="ltr" />
          </Form.Item>
          <Form.Item name={['db', 'password']} label={t('set_db_password')} extra={info.dbPasswordSet ? t('set_db_password_hint') : null}>
            <Input.Password dir="ltr" autoComplete="new-password" />
          </Form.Item>
        </div>
        <Space>
          <Button icon={<ApiOutlined />} loading={test?.busy} onClick={testDb}>
            {t('set_db_test')}
          </Button>
          {test && !test.busy && (test.ok ? <span className="c-ok">{t('set_db_ok')}</span> : <span className="c-error">{t('set_db_fail')}: {test.message || test.reason}</span>)}
        </Space>
      </Card>

      <Card size="small" title={t('set_programs')}>
        <Form.Item name="phpPath" label={t('set_php')} extra={t('set_php_hint', { path: info.detected.php || '—' })}>
          <Input dir="ltr" allowClear />
        </Form.Item>
        <Form.Item name="xamppPath" label={t('set_xampp')} extra={t('set_xampp_hint', { path: info.detected.xampp })}>
          <Input dir="ltr" allowClear />
        </Form.Item>
      </Card>

      <Card size="small" title={t('set_advanced')}>
        <div className="form-grid">
          <Form.Item name="appPort" label={t('set_app_port')}>
            <InputNumber min={1024} max={65535} />
          </Form.Item>
          {!isWin && (
            <>
              <Form.Item name="httpPort" label={t('set_http_port')}>
                <InputNumber min={1} max={65535} />
              </Form.Item>
              <Form.Item name="httpsPort" label={t('set_https_port')}>
                <InputNumber min={1} max={65535} />
              </Form.Item>
            </>
          )}
        </div>
        <Typography.Text type="secondary" className="small">
          {t('set_ports_hint')}
        </Typography.Text>
      </Card>

      <div className="settings-save">
        <Button type="primary" size="large" icon={<SaveOutlined />} loading={saving} onClick={save}>
          {t('save')}
        </Button>
      </div>
    </Form>
  )
}
