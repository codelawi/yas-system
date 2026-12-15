import { Input, Typography } from 'antd'
import { useLang } from './i18n'
import { normalizeName } from './offlineData'

/*
 * Names typed in Arabic and English together (documents and folders). Left alone, a browser moves
 * the English words, numbers and dashes around the Arabic ones ("مستند 2026-12-15" shows as
 * 15-12-2026), and differently with the interface's language. Here a name with any Arabic in it
 * always reads from right to left in the order it was typed, with each English part or number kept
 * left to right inside it.
 */

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/
const WORD = '[A-Za-z\\u00C0-\\u024F0-9]+'
const ITEM = `(?:\\(${WORD}(?:[ .,:/&'+_-]+${WORD})*\\)|${WORD})`
/** English words and numbers next to each other, with what joins them and whole brackets. */
const LATIN_RUN = new RegExp(`${ITEM}(?:[ .,:/&'+#@%_-]*${ITEM})*`, 'g')

/** Marks that only set the direction: never part of a name. */
const MARKS = /[‎‏؜‪-‮⁦-⁩]/g
const LRI = '⁦'
const RLI = '⁧'
const PDI = '⁩'

export const hasArabic = (text) => ARABIC.test(text ?? '')

/** A name's parts in the order typed: [{ text, latin }]. */
export function nameParts(name) {
  const text = String(name ?? '').replace(MARKS, '')
  if (!hasArabic(text)) return text ? [{ text, latin: true }] : []
  const parts = []
  let from = 0
  for (const match of text.matchAll(LATIN_RUN)) {
    if (match.index > from) parts.push({ text: text.slice(from, match.index), latin: false })
    parts.push({ text: match[0], latin: true })
    from = match.index + match[0].length
  }
  if (from < text.length) parts.push({ text: text.slice(from), latin: false })
  return parts
}

/** A name to show, alone or inside a sentence. Only to show: what is saved has no marks. */
export function nameText(name) {
  if (!name) return name
  const parts = nameParts(name).map((p) => (p.latin ? LRI + p.text + PDI : p.text))
  return hasArabic(name) ? RLI + parts.join('') + PDI : parts.join('')
}

/** A name as typed or edited, without marks copied from a page. */
export const cleanName = (name) => String(name ?? '').replace(MARKS, '')

/** A field for a name: mixed names also show under it as they will on every page. */
export function NameInput({ value, onChange, ...props }) {
  const { t } = useLang()
  const mixed = hasArabic(value) && nameParts(value).some((p) => p.latin)
  return (
    <>
      <Input {...props} maxLength={191} dir={hasArabic(value) ? 'rtl' : undefined} value={value} onChange={(e) => onChange?.(cleanName(e.target.value))} />
      {mixed && (
        <Typography.Text type="secondary" className="name-preview">
          {t('name_preview')} <b>{nameText(value)}</b>
        </Typography.Text>
      )}
    </>
  )
}

/** Arabic numbers as 0-9, and dashes, dots and slashes as spaces: what is typed differently but means the same. */
const searchable = (text) =>
  normalizeName(
    cleanName(text)
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06f0)
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' '),
  )

/** Whether the texts together hold every word typed, whatever the order: `matcher(q)(title, folder)`. */
export function nameMatcher(query) {
  const words = searchable(query).split(' ').filter(Boolean)
  return (...texts) => {
    const text = searchable(texts.filter(Boolean).join(' '))
    return words.every((word) => text.includes(word))
  }
}
