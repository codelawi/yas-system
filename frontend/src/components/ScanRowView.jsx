import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Alert, Button, Card, Col, Empty, Image, Row, Tag, Typography } from 'antd'
import { ApartmentOutlined, FileTextOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useLang } from '../i18n'
import { usePhone } from '../nav'
import FieldList from './FieldList'
import { nameText } from '../names'

/**
 * A scan document row found by the scan page, laid out like the equipment page (EquipmentView):
 * the scanned text as the serial number, the document's columns as the details, and the photo
 * of the line read. Accessory rows show as accessories: listed on their main row's page, and
 * their own page says which row they belong to. Read only: it is not equipment of the system.
 * It names its document and folder, with a button that opens the document on this row.
 */
export default function ScanRowView({ item }) {
  const { t } = useLang()
  const phone = usePhone()
  // The photo may not be on the phone without a connection: then there is none
  const [photoFailed, setPhotoFailed] = useState(false)
  const photo = item.photo_url && !photoFailed && (
    <Card title={t('photo')} style={{ marginBottom: 16 }}>
      <Image src={item.photo_url} className="equipment-photo" alt={item.serial_number} onError={() => setPhotoFailed(true)} />
    </Card>
  )

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Typography.Text type="secondary">
            {item.parent ? t('accessory') : t('serial_number')}
            {item.display_name && ` · ${item.display_name}`}
          </Typography.Text>
          <Typography.Title level={2} className="serial eq-title" style={{ margin: 0 }} copyable={!!item.serial_number}>
            {item.serial_number || item.display_name || '—'}
          </Typography.Title>
          {item.row_no != null && <Tag title={t('row_no_long')}>{t('row_no')} {item.row_no}</Tag>}
        </div>
      </div>

      {item.document && (
        <Alert
          type="info"
          showIcon
          icon={<FileTextOutlined />}
          style={{ marginBottom: 16 }}
          title={t('scan_in_document', { title: nameText(item.document.title), folder: nameText(item.document.folder) || '—' })}
          action={
            <Link to={`/scan-documents/${item.document.id}?row=${item.id}`}>
              <Button type="primary">{t('scan_open_in_document')}</Button>
            </Link>
          }
        />
      )}

      {item.parent && (
        <Alert
          type="info"
          showIcon
          icon={<ApartmentOutlined />}
          style={{ marginBottom: 16 }}
          title={
            <span>
              {t('accessory_of')}:{' '}
              <Link to={`/row/${item.parent.id}`}>
                {item.parent.display_name && `${item.parent.display_name} · `}
                <span className="serial">{item.parent.serial_number}</span>
              </Link>
            </span>
          }
        />
      )}

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={16}>
          {phone && photo}
          <Card title={t('details')}>
            <FieldList fields={item.fields} />
            {item.scanned_at && (
              <div className="meta">
                {t('created_at')}: {dayjs(item.scanned_at).format('YYYY-MM-DD HH:mm')}
                {item.scanned_by && ` · ${item.scanned_by}`}
              </div>
            )}
          </Card>
          {!item.parent && (
            <Card
              title={
                <span>
                  <ApartmentOutlined /> {t('accessories')} ({item.accessories?.length || 0})
                </span>
              }
              style={{ marginTop: 16 }}
            >
              {item.accessories?.length ? (
                <div className="accessory-list">
                  {item.accessories.map((a) => {
                    const details = (a.fields || []).filter((f) => f.value !== a.display_name).slice(0, 2)
                    return (
                      <Link key={a.id} to={`/row/${a.id}`} className="accessory-item">
                        <span className="accessory-name">{a.display_name || t('accessory')}</span>
                        <span className="serial">{a.serial_number || '—'}</span>
                        {details.length > 0 && (
                          <Typography.Text type="secondary" className="accessory-extra">
                            {details.map((f) => `${f.key}: ${f.value.split('\n')[0]}`).join(' · ')}
                          </Typography.Text>
                        )}
                      </Link>
                    )
                  })}
                </div>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('no_accessories')} />
              )}
            </Card>
          )}
        </Col>
        <Col xs={24} lg={8}>
          {!phone && photo}
        </Col>
      </Row>
    </div>
  )
}
