import api from './api'
import { serialFromCode } from './offlineData'

/**
 * The equipment a scanned code may mean when it is not exactly a serial number: a maker's Data
 * Matrix holding more than the number, or a printed line with several groups (LookupController,
 * also answered by the phone's copy). Works for vouchers and stocktakes, which need one unit:
 *   sure  the one unit whose serial number or field is the code, spaces aside; or null
 *   list  units to choose from, when it is less certain
 */
export async function nearEquipment(code) {
  const { data } = await api.get('/lookup', { params: { code: serialFromCode(code), scope: 'equipment' } })
  const units = data.matches.filter((m) => m.type === 'equipment' && m.serial_number)
  if (units.length === 1 && ['exact', 'spaces'].includes(data.how)) return { sure: units[0], list: [] }
  return { sure: null, list: units }
}

/** What the camera shows to choose one of them (CodeScanner). `onChoose(unit)` answers like onCode. */
export const chooseUnit = (units, t, onChoose, none = null) => ({
  type: 'choice',
  text: t(units.length === 1 ? 'scanner_is_it' : 'scanner_which'),
  choices: units.slice(0, 8).map((unit) => ({
    key: unit.id,
    title: unit.serial_number,
    text: [unit.display_name, unit.parent && `${t('accessory_of')} ${unit.parent.display_name || unit.parent.serial_number}`].filter(Boolean).join(' · '),
    run: () => onChoose(unit),
  })),
  none,
})
