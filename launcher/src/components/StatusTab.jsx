import { useState } from 'react'
import { Alert, Button, Card, Modal, QRCode, Space, Tag, Tooltip, Typography } from 'antd'
import {
  CheckCircleFilled,
  CloseCircleFilled,
  CopyOutlined,
  ExclamationCircleFilled,
  ExportOutlined,
  FolderOpenOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  PlayCircleFilled,
  PoweroffOutlined,
  PrinterOutlined,
  RedoOutlined,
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

export default function StatusTab() {
  const { t, lang, state, withPin, stop, quit } = useLauncher()
  const { phase, parts, steps, notices, info } = state
  const look = PHASE_LOOK[phase] || 'off'
  const up = ['running', 'problem'].includes(phase)
  const busy = ['starting', 'stopping'].includes(phase)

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
              <Button size="large" type="primary" icon={<PlayCircleFilled />} loading={phase === 'starting'} onClick={() => launcher.start()}>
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
      </Card>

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
