import { useState } from 'react'
import { Card, Col, Image, Row, Tag, Typography } from 'antd'
import dayjs from 'dayjs'
import { useLang } from '../i18n'
import { usePhone } from '../nav'
import FieldList from './FieldList'

/**
 * A scan document row found by the scan page, laid out like the equipment page (EquipmentView):
 * the scanned text as the serial number, the document's columns as the details, and the photo
 * of the line read. Read only: it is not equipment of the system.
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
            {t('serial_number')}
            {item.display_name && ` · ${item.display_name}`}
          </Typography.Text>
          <Typography.Title level={2} className="serial eq-title" style={{ margin: 0 }} copyable={!!item.serial_number}>
            {item.serial_number || item.display_name || '—'}
          </Typography.Title>
          {item.row_no != null && <Tag title={t('row_no_long')}>{t('row_no')} {item.row_no}</Tag>}
        </div>
      </div>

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
        </Col>
        <Col xs={24} lg={8}>
          {!phone && photo}
        </Col>
      </Row>
    </div>
  )
}
