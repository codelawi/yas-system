import { useEffect, useState } from 'react'
import { Alert, App, Button, Card, Empty, Input, Progress, Space, Steps, Table, Tag, Typography } from 'antd'
import { CloudDownloadOutlined, DatabaseOutlined, DeleteOutlined, FolderOpenOutlined, KeyOutlined, ReloadOutlined, RollbackOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons'
import { useLauncher } from '../App.jsx'
import { formatTime } from './StatusTab.jsx'

const launcher = window.launcher

// The install steps as shown (the small ones in between count with the one before)
const ORDER = ['download', 'verify', 'download_launcher', 'extract', 'stop', 'backup', 'swap', 'migrate', 'start', 'cleanup', 'done']
const SHOWN = ['download', 'extract', 'backup', 'swap', 'migrate', 'start', 'done']

function InstallProgress({ install }) {
  const { t } = useLauncher()
  if (!install) return null
  const { step, error, rolledBack, version, progress, launcher: launcherNote } = install
  if (step === 'done') {
    return (
      <Alert
        type="success"
        showIcon
        message={t('upd_done', { version })}
        description={launcherNote === 'next_time' ? t('upd_launcher_next_time') : launcherNote === 'failed' ? t('update_launcher_failed') : null}
      />
    )
  }
  if (step === 'failed' || (error && step !== 'rollback')) {
    return <Alert type={rolledBack === false ? 'error' : 'warning'} showIcon message={t(`update_${error || 'failed'}`)} description={rolledBack ? t('upd_failed_rolled_back') : rolledBack === false ? t('update_rollback_files_failed', { dir: '.update' }) : t('upd_failed_before')} />
  }
  if (step === 'rollback') return <Alert type="warning" showIcon message={t('upd_step_rollback')} description={error ? t(`update_${error}`) : null} />
  const at = ORDER.indexOf(step)
  const current = SHOWN.reduce((found, s, i) => (ORDER.indexOf(s) <= at ? i : found), 0)
  return (
    <div className="install">
      <Typography.Text strong>{t('upd_installing', { version })}</Typography.Text>
      <Steps size="small" current={current} items={SHOWN.map((s) => ({ title: t(`upd_step_${s}`) }))} className="install-steps" />
      {progress !== null && progress !== undefined && <Progress percent={Math.round(progress * 100)} size="small" />}
    </div>
  )
}

function Updates() {
  const { t, lang, state, withPin, message } = useLauncher()
  const { modal } = App.useApp()
  const [busy, setBusy] = useState(null)
  const [token, setToken] = useState('')
  const u = state.update || {}
  const latest = u.latest
  const hasToken = state.settings.hasGithubToken

  const check = async () => {
    setBusy('check')
    await launcher.updateCheck()
    setBusy(null)
  }
  const install = () =>
    modal.confirm({
      title: t('upd_install_confirm', { version: latest.version }),
      content: t('upd_install_confirm_text'),
      okText: t('upd_install', { version: latest.version }),
      cancelText: t('cancel'),
      onOk: async () => {
        const r = await withPin('update', (pin) => launcher.updateInstall(pin))
        if (r?.reason === 'git_copy') message.warning(t('upd_git_copy'))
      },
    })
  const saveToken = async (value) => {
    setBusy('token')
    const r = await withPin('token', (pin) => launcher.setToken(value, pin))
    setBusy(null)
    if (r?.ok) {
      setToken('')
      if (r.error) message.warning(t(`upd_error_${r.error}`))
      else message.success(t('set_saved'))
    } else if (r?.reason === 'bad_format' || r?.reason === 'no_encryption') message.error(t(`token_${r.reason}`))
  }

  return (
    <Card
      size="small"
      title={t('upd_title')}
      extra={
        <Button size="small" icon={<ReloadOutlined />} loading={busy === 'check' || u.checking} disabled={u.busy} onClick={check}>
          {t('upd_check')}
        </Button>
      }
    >
      <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <div className="addr-row">
          <span className="addr-label">{t('upd_current')}</span>
          {u.current ? <bdi className="mono">{u.current}</bdi> : <span className="muted">{t('upd_current_unknown')}</span>}
        </div>
        {latest && (
          <div className="addr-row">
            <span className="addr-label">{t('upd_latest')}</span>
            <bdi className="mono">{latest.version}</bdi>
            {latest.publishedAt && <span className="muted small">{t('upd_published', { date: formatTime(latest.publishedAt, lang, true) })}</span>}
            {!u.available && !u.error && <Tag color="success">{t('upd_up_to_date')}</Tag>}
            {latest.url && (
              <Button size="small" type="link" className="link-button" onClick={() => launcher.openUrl(latest.url)}>
                {t('upd_open_release')}
              </Button>
            )}
          </div>
        )}
        {u.gitCopy && <Alert type="info" showIcon message={t('upd_git_copy')} />}
        {!hasToken && !latest && <Alert type="info" showIcon message={t('upd_no_token')} />}
        {u.error && !u.busy && <Alert type="warning" showIcon message={t(`upd_error_${u.error}`)} />}
        {u.available && !u.busy && u.install?.step !== 'done' && (
          <Alert
            type="info"
            showIcon
            icon={<CloudDownloadOutlined />}
            message={t('upd_available', { version: latest.version })}
            description={t('upd_available_hint')}
            action={
              <Button type="primary" disabled={u.gitCopy} onClick={install}>
                {t('upd_install', { version: latest.version })}
              </Button>
            }
          />
        )}
        {(u.busy || u.install) && <InstallProgress install={u.install} />}
        {u.available && latest.notes && (
          <details className="release-notes">
            <summary>{t('upd_notes')}</summary>
            <div dir="auto">{latest.notes}</div>
          </details>
        )}
        {u.checkedAt && <span className="muted small">{t('upd_checked_at', { time: formatTime(u.checkedAt, lang, true) })}</span>}

        <div className="token">
          <div className="addr-row">
            <span className="addr-label">
              <KeyOutlined /> {t('token_title')}
            </span>
            <Tag color={hasToken ? 'success' : 'default'}>{hasToken ? t('token_saved') : t('token_none')}</Tag>
            {hasToken && (
              <Button size="small" danger type="text" icon={<DeleteOutlined />} loading={busy === 'token'} onClick={() => saveToken('')}>
                {t('token_remove')}
              </Button>
            )}
          </div>
          <Space.Compact style={{ width: '100%', maxWidth: 560 }}>
            <Input.Password dir="ltr" value={token} placeholder={t('token_placeholder')} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
            <Button icon={<SaveOutlined />} disabled={!token.trim()} loading={busy === 'token'} onClick={() => saveToken(token)}>
              {t('token_save')}
            </Button>
          </Space.Compact>
          <Typography.Paragraph type="secondary" className="small token-hint">
            {t('token_hint')}
          </Typography.Paragraph>
        </div>
      </Space>
    </Card>
  )
}

function Backups() {
  const { t, lang, state, withPin, message } = useLauncher()
  const { modal } = App.useApp()
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(null)
  const load = () => launcher.backups().then(setData)
  const up = ['running', 'problem'].includes(state.phase)
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again when the system starts or stops
  }, [up])

  const now = async () => {
    setBusy('now')
    const r = await launcher.backupNow()
    setBusy(null)
    if (r?.file) message.success(t('bk_made', { file: r.file }))
    else message.error(t('backup_failed'))
    load()
  }
  const restore = (file) =>
    modal.confirm({
      title: t('bk_restore_confirm', { file: file || '' }),
      content: t('bk_restore_confirm_text'),
      okText: t('bk_restore'),
      okButtonProps: { danger: true },
      cancelText: t('cancel'),
      onOk: async () => {
        setBusy(file || 'file')
        const r = await withPin('restore', (pin) => (file ? launcher.restore(file, pin) : launcher.restoreFile(pin)))
        setBusy(null)
        if (r?.ok) message.success(t('bk_restored', { safety: r.safety }))
        else if (r && !['canceled', 'need_pin'].includes(r.reason)) message.error(t('restore_failed', { file: file || '' }))
        load()
      },
    })

  const list = data?.backups || []
  return (
    <Card
      size="small"
      title={t('bk_title')}
      extra={
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={load}>
            {t('refresh')}
          </Button>
        </Space>
      }
    >
      {data?.error === 'no_mysql' ? (
        <Alert type="info" showIcon message={t('bk_need_db')} />
      ) : (
        <Space direction="vertical" style={{ width: '100%' }}>
          {data?.folder && (
            <div className="addr-row">
              <span className="addr-label">{t('bk_folder')}</span>
              <bdi className="mono small">{data.folder}</bdi>
              <Button size="small" icon={<FolderOpenOutlined />} onClick={() => launcher.openFolder(data.folder)}>
                {t('bk_open_folder')}
              </Button>
            </div>
          )}
          <Space wrap>
            <Button type="primary" icon={<DatabaseOutlined />} loading={busy === 'now'} onClick={now}>
              {t('bk_now')}
            </Button>
            <Button icon={<UploadOutlined />} loading={busy === 'file'} onClick={() => restore(null)}>
              {t('bk_restore_file')}
            </Button>
          </Space>
          {list.length ? (
            <Table
              size="small"
              rowKey="file"
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              dataSource={list}
              columns={[
                { title: t('bk_col_file'), dataIndex: 'file', render: (f) => <bdi className="mono small">{f}</bdi> },
                { title: t('bk_col_date'), dataIndex: 'created_at', render: (d) => formatTime(d, lang, true) },
                { title: t('bk_col_size'), dataIndex: 'size', render: (s) => t('bk_size_mb', { mb: (s / 1048576).toFixed(1) }) },
                {
                  title: '',
                  key: 'restore',
                  render: (_, b) => (
                    <Button size="small" icon={<RollbackOutlined />} loading={busy === b.file} onClick={() => restore(b.file)}>
                      {t('bk_restore')}
                    </Button>
                  ),
                },
              ]}
            />
          ) : (
            data && <Empty description={t('bk_none')} />
          )}
          <Typography.Text type="secondary" className="small">
            {t('bk_auto_hint')}
          </Typography.Text>
        </Space>
      )}
    </Card>
  )
}

export default function MaintenanceTab() {
  return (
    <div className="settings">
      <Updates />
      <Backups />
    </div>
  )
}
