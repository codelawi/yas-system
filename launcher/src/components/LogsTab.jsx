import { useDeferredValue, useMemo, useState } from 'react'
import { Alert, Button, Card, Empty, Input, Segmented, Space, Switch, Typography } from 'antd'
import { BulbOutlined, CopyOutlined, FolderOpenOutlined } from '@ant-design/icons'
import { useLauncher } from '../App.jsx'
import { formatTime } from './StatusTab.jsx'

const launcher = window.launcher
const SOURCES = ['all', 'launcher', 'system', 'app', 'apache', 'mysql']
const SHOWN = 500

function Entry({ e }) {
  const { t, lang } = useLauncher()
  const [open, setOpen] = useState(false)
  const text = e.k ? t(e.k, e.p) : e.text
  return (
    <div className={`log log-${e.level}`}>
      <span className="log-time mono">{formatTime(e.time, lang, true)}</span>
      <span className={`log-src src-${e.source}`}>{t(`src_${e.source}`)}</span>
      <div className="log-body">
        <bdi className="log-text">{text}</bdi>
        {e.known && (
          <div className="log-known">
            <BulbOutlined /> <b>{t(`known_${e.known}_title`)}</b> — {t(`known_${e.known}_fix`)}
          </div>
        )}
        {e.detail && (
          <>
            <Button type="link" size="small" className="log-more" onClick={() => setOpen(!open)}>
              {t('show_details')}
            </Button>
            {open && <pre className="log-detail" dir="ltr">{e.detail}</pre>}
          </>
        )}
      </div>
    </div>
  )
}

export default function LogsTab() {
  const { t, lang, logs, message } = useLauncher()
  const [source, setSource] = useState('all')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query.trim().toLowerCase())

  const filtered = useMemo(() => {
    const out = logs.filter(
      (e) =>
        (source === 'all' || e.source === source) &&
        (!errorsOnly || e.level === 'error' || e.level === 'warn') &&
        (!q || `${e.text} ${e.k ? t(e.k, e.p) : ''} ${e.detail || ''}`.toLowerCase().includes(q)),
    )
    return out.slice(-SHOWN).reverse()
  }, [logs, source, errorsOnly, q, t])

  // Known problems seen in the logs, newest first, once each
  const known = useMemo(() => {
    const seen = new Map()
    for (const e of logs) {
      if (!e.known) continue
      const k = seen.get(e.known) || { id: e.known, n: 0, time: 0 }
      k.n++
      k.time = Math.max(k.time, e.time)
      seen.set(e.known, k)
    }
    return [...seen.values()].sort((a, b) => b.time - a.time)
  }, [logs])

  const copy = () => {
    const text = filtered
      .slice()
      .reverse()
      .map((e) => `[${new Date(e.time).toISOString()}] ${e.source} ${e.level.toUpperCase()} ${e.text}${e.detail ? `\n${e.detail}` : ''}`)
      .join('\n')
    navigator.clipboard.writeText(text)
    message.success(t('copied'))
  }

  return (
    <div className="logs-tab">
      {known.length > 0 && (
        <Card size="small" title={<span><BulbOutlined /> {t('known_problems')}</span>} className="known-card">
          <Space direction="vertical" style={{ width: '100%' }}>
            {known.map((k) => (
              <Alert
                key={k.id}
                type="warning"
                showIcon
                message={<b>{t(`known_${k.id}_title`)}</b>}
                description={
                  <>
                    <div>
                      <b>{t('what_to_do')}:</b> {t(`known_${k.id}_fix`)}
                    </div>
                    <div className="muted small">{t('known_seen', { time: formatTime(k.time, lang, true), n: k.n })}</div>
                  </>
                }
              />
            ))}
          </Space>
        </Card>
      )}
      <div className="logs-toolbar">
        <Segmented value={source} onChange={setSource} options={SOURCES.map((s) => ({ value: s, label: t(`src_${s}`) }))} />
        <Space>
          <Switch checked={errorsOnly} onChange={setErrorsOnly} size="small" /> <span>{t('errors_only')}</span>
        </Space>
        <Input.Search allowClear placeholder={t('search')} value={query} onChange={(e) => setQuery(e.target.value)} style={{ maxWidth: 260 }} />
        <Button icon={<CopyOutlined />} onClick={copy} disabled={!filtered.length}>
          {t('copy_logs')}
        </Button>
        <Button icon={<FolderOpenOutlined />} onClick={() => launcher.openLogs()}>
          {t('open_logs_folder')}
        </Button>
      </div>
      <div className="logs-list">
        {filtered.length ? filtered.map((e) => <Entry key={e.id} e={e} />) : <Empty description={t('logs_empty')} />}
      </div>
      <Typography.Text type="secondary" className="small">
        {t('logs_note', { n: SHOWN })}
      </Typography.Text>
    </div>
  )
}
