import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, Empty, Input, Spin, Typography } from 'antd'
import { NumberOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import api, { errorKey } from '../api'
import { useLang } from '../i18n'
import { useAuth } from '../auth'
import { readOfflineMeta, useOfflineState } from '../offline'

/** «كم موجود؟»: the name of a kind of equipment, and at once how many there are, how many are out and with whom. */
export default function CountPage() {
  const { t } = useLang()
  const { user, requirePin } = useAuth()
  const { offline } = useOfflineState()
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null) // { q, kinds }
  const [error, setError] = useState(null)
  const [date, setDate] = useState(null)
  const asked = useRef(0)
  const text = q.trim()

  useEffect(() => {
    if (!text) return undefined
    const turn = ++asked.current
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get('/equipment/availability', { params: { q: text } })
        if (turn !== asked.current) return
        setFound({ q: text, kinds: data.kinds })
        setError(null)
      } catch (e) {
        if (turn === asked.current) setError(errorKey(e) || 'error')
      }
    }, 200)
    return () => clearTimeout(timer)
  }, [text, user])

  useEffect(() => {
    if (offline) readOfflineMeta().then((meta) => setDate(meta?.generated_at || null))
  }, [offline])

  const kinds = text && found ? found.kinds : null
  return (
    <div className="page count-page">
      <Typography.Title level={3}>
        <NumberOutlined /> {t('count_title')}
      </Typography.Title>
      <Input.Search size="large" autoFocus allowClear value={q} placeholder={t('count_placeholder')} onChange={(e) => setQ(e.target.value)} enterButton={false} />
      {offline && date && (
        <Typography.Paragraph type="secondary" className="count-date">
          {t('count_from_copy')} <span dir="ltr">{dayjs(date).format('YYYY-MM-DD HH:mm')}</span>
        </Typography.Paragraph>
      )}
      {error && <Typography.Paragraph type="danger">{t(error)}</Typography.Paragraph>}
      {!text && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('count_hint')} />}
      {text && !kinds && !error && <Spin className="page-spin" />}
      {kinds?.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('count_none')} />}
      {kinds?.map((kind) => (
        <Card key={kind.key} size="small" className="count-card" title={kind.group_id ? <Link to={`/groups/${kind.group_id}`}>{kind.title}</Link> : kind.title}>
          <div className="count-numbers">
            {[
              ['total', kind.total],
              ['available', kind.available],
              ['held', kind.held],
            ].map(([key, n]) => (
              <div key={key} className={`count-number count-${key}`}>
                <b>{n}</b>
                <span>{t(`count_${key}`)}</span>
              </div>
            ))}
          </div>
          {kind.holders?.length > 0 && (
            <ul className="count-holders">
              {kind.holders.map((h) => (
                <li key={h.holder}>
                  <bdi>{h.holder || '—'}</bdi> <b>{h.count}</b>
                </li>
              ))}
            </ul>
          )}
          {kind.held > 0 && !kind.holders && (
            <Typography.Link onClick={requirePin}>{t('count_holders_pin')}</Typography.Link>
          )}
        </Card>
      ))}
    </div>
  )
}
