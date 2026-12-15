import { App, Input, Radio, Typography } from 'antd'
import { useAuth } from './auth'
import api, { errorKey } from './api'
import { useLang } from './i18n'
import { nameText } from './names'

/**
 * Runs a delete request. When it would delete more than 5 equipment the server
 * answers "pin_required:N": we then ask for the PIN (again, even if unlocked)
 * and send the request once more with it.
 * Returns the response, or null when the user cancelled.
 */
export function useLargeDelete() {
  const { t } = useLang()
  const { modal } = App.useApp()

  const askPin = (count, error) =>
    new Promise((resolve) => {
      let pin = ''
      modal.confirm({
        title: t('big_delete_title', { n: count }),
        okText: t('delete'),
        okButtonProps: { danger: true },
        cancelText: t('cancel'),
        content: (
          <div>
            <Typography.Paragraph>{t('big_delete_body', { n: count })}</Typography.Paragraph>
            {error && <Typography.Paragraph type="danger">{error}</Typography.Paragraph>}
            <Input.Password autoFocus inputMode="numeric" maxLength={8} placeholder={t('pin')} onChange={(e) => (pin = e.target.value.replace(/\D/g, ''))} style={{ letterSpacing: 4 }} />
          </div>
        ),
        onOk: () => resolve(pin || null),
        onCancel: () => resolve(null),
      })
    })

  return async (send) => {
    let pin
    let count = ''
    for (;;) {
      try {
        return await send(pin)
      } catch (e) {
        const key = errorKey(e) || ''
        if (key.startsWith('pin_required:')) {
          count = key.split(':')[1]
          pin = await askPin(count)
        } else if (pin && key === 'wrong_pin') {
          pin = await askPin(count, t('wrong_pin'))
        } else {
          throw e
        }
        if (!pin) return null
      }
    }
  }
}

/**
 * Asks before deleting equipment. When they have rows in scan documents it also asks whether those
 * rows go too. Returns `remove(ids, { title, description }, send)`: send(body) makes the request;
 * the answer is null when the user cancelled.
 */
export function useDeleteEquipment() {
  const { t } = useLang()
  const { modal } = App.useApp()
  const { requirePin } = useAuth()
  const deleteWithPin = useLargeDelete()

  return async (ids, { title, description }, send) => {
    if (!(await requirePin())) return null
    const { data: found } = await api.get('/equipment/document-rows', { params: { ids: ids.join(',') } })
    let withRows = false
    const sure = await new Promise((resolve) => {
      modal.confirm({
        title,
        content: (
          <>
            {description}
            {found.rows > 0 && (
              <>
                <Typography.Paragraph style={{ marginTop: 8 }}>{t('delete_rows_found', { n: found.rows })}</Typography.Paragraph>
                <ul className="delete-rows-documents">
                  {found.documents.slice(0, 5).map((d) => (
                    <li key={d.id}>
                      {nameText(d.title)} ({d.rows})
                    </li>
                  ))}
                  {found.documents.length > 5 && <li>{t('delete_rows_more', { n: found.documents.length - 5 })}</li>}
                </ul>
                <Radio.Group
                  className="delete-rows-choice"
                  defaultValue={false}
                  onChange={(e) => (withRows = e.target.value)}
                  options={[
                    { value: false, label: t('delete_equipment_only') },
                    { value: true, label: t('delete_equipment_and_rows') },
                  ]}
                />
              </>
            )}
          </>
        ),
        okText: t('delete'),
        cancelText: t('cancel'),
        okButtonProps: { danger: true },
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      })
    })
    if (!sure) return null
    return deleteWithPin((pin) => send({ ...(pin && { pin }), ...(withRows && { with_rows: true }) }))
  }
}
