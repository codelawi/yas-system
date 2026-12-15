import { Children, cloneElement, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  App,
  AutoComplete as AntAutoComplete,
  Button,
  Calendar,
  DatePicker as AntDatePicker,
  Dropdown as AntDropdown,
  Empty,
  Input,
  Modal,
  Popconfirm as AntPopconfirm,
  Popover as AntPopover,
  Select as AntSelect,
  Spin,
} from 'antd'
import { CheckOutlined, CloseCircleOutlined, LeftOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useLang } from '../i18n'
import { usePhone } from '../nav'

/*
 * Everything that opens beside a button or a field: menus, lists to choose from, "are you sure?",
 * dates. On a computer they are antd's own. On a phone they come up from the bottom of the screen
 * as a sheet, with large rows. Same props as antd's: pages import these in place of antd's and
 * need not know which one shows.
 */

/** Longer lists get a search box. */
const SEARCH_FROM = 8
/** Rows drawn at once in a long list; the search finds the rest. */
const MAX_ROWS = 200

/**
 * Runs what was chosen. `late`: once the sheet is gone, for a text editor that takes the focus
 * back (the sheet holds it while open). Otherwise at once: a phone only opens a window or the
 * camera right at the tap.
 */
function useChosen(late) {
  const waiting = useRef(null)
  const run = (action) => {
    if (late) waiting.current = action
    else action()
  }
  const afterOpenChange = (open) => {
    if (open) return
    const action = waiting.current
    waiting.current = null
    // After the sheet has given the focus back, or it would take it from the editor midway
    if (action) setTimeout(action, 50)
  }
  return [run, afterOpenChange]
}

/** A dialog on a phone is a sheet already (phone.css); this one holds a list or a panel. */
function Sheet({ open, onClose, title, children, footer, afterOpenChange }) {
  return (
    // A click in the sheet must not reach the row or card the field is in
    <span className="sheet-host" onClick={(e) => e.stopPropagation()}>
      <Modal open={open} title={title} footer={footer ?? null} onCancel={onClose} afterOpenChange={afterOpenChange} className="pick-sheet" destroyOnHidden>
        {children}
      </Modal>
    </span>
  )
}

function SheetRow({ icon, label, selected, danger, disabled, onClick, check }) {
  return (
    <button type="button" className={`sheet-row${selected ? ' is-selected' : ''}${danger ? ' is-danger' : ''}`} disabled={disabled} aria-pressed={check ? !!selected : undefined} onClick={onClick}>
      {icon && <span className="sheet-row-icon">{icon}</span>}
      <span className="sheet-row-label">{label}</span>
      {selected && <CheckOutlined className="sheet-row-check" />}
    </button>
  )
}

/** What a field is called on the page: its own name, its form label, or its placeholder. */
function fieldTitle(element, props) {
  if (props['aria-label']) return props['aria-label']
  const own = props.id && document.querySelector(`label[for="${CSS.escape(props.id)}"]`)
  const form = own || element?.closest?.('.ant-form-item')?.querySelector('.ant-form-item-label label')
  const label = form || element?.closest?.('.phone-field, .voucher-field, .voucher-import-field')?.querySelector('span')
  return label?.innerText?.trim() || props.placeholder || null
}

/* ---------- Are you sure? */

function PhoneConfirm({ title, description, okText, cancelText, okButtonProps, onConfirm, onCancel, disabled, children }) {
  const { modal } = App.useApp()
  const child = Children.only(children)
  const ask = (e) => {
    child.props.onClick?.(e)
    if (disabled) return
    modal.confirm({
      title,
      content: description,
      okText,
      cancelText,
      okButtonProps,
      // Not waited for: the sheet leaves before anything the action asks for (the PIN) comes up
      onOk: () => {
        onConfirm?.()
      },
      onCancel: () => onCancel?.(),
    })
  }
  return cloneElement(child, { onClick: ask })
}

export function Popconfirm(props) {
  return usePhone() ? <PhoneConfirm {...props} /> : <AntPopconfirm {...props} />
}

/* ---------- Menus */

function PhoneMenu({ menu, children, disabled, afterClose }) {
  const { t } = useLang()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(null)
  const [run, afterOpenChange] = useChosen(afterClose)
  const child = Children.only(children)
  const choose = (item) => (domEvent) => {
    setOpen(false)
    const info = { key: item.key, domEvent }
    run(() => {
      item.onClick?.(info)
      menu.onClick?.(info)
    })
  }
  return (
    <>
      {cloneElement(child, {
        'aria-haspopup': 'dialog',
        onClick: (e) => {
          child.props.onClick?.(e)
          if (disabled) return
          setTitle(e.currentTarget.innerText?.trim() || child.props['aria-label'] || null)
          setOpen(true)
        },
      })}
      <Sheet open={open} onClose={() => setOpen(false)} title={title || t('sheet_choose')} afterOpenChange={afterOpenChange}>
        <div className="sheet-rows">
          {menu.items.filter(Boolean).map((item, i) =>
            item.type === 'divider' ? (
              <hr key={item.key ?? `line-${i}`} />
            ) : (
              <SheetRow key={item.key} icon={item.icon} label={item.label} danger={item.danger} disabled={item.disabled} onClick={choose(item)} />
            ),
          )}
        </div>
      </Sheet>
    </>
  )
}

/** A menu of `menu.items` (rows and dividers). `afterClose`: see useChosen. */
export function Dropdown({ afterClose, ...props }) {
  return usePhone() ? <PhoneMenu {...props} afterClose={afterClose} /> : <AntDropdown {...props} />
}

/** Something shown on a tap. */
function PhonePopover({ content, title, children }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      {cloneElement(Children.only(children), { onClick: () => setOpen(true) })}
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="sheet-center">{content}</div>
      </Sheet>
    </>
  )
}

export function Popover(props) {
  return usePhone() ? <PhonePopover {...props} /> : <AntPopover {...props} />
}

/* ---------- Lists to choose from */

/** Options as one list, with a heading before each group of them. */
const flat = (options = []) => options.flatMap((o) => (o.options ? [{ heading: o.label, key: `heading-${o.label}` }, ...o.options] : [o]))

const contains = (text, input) => String(text ?? '').toLowerCase().includes(input.trim().toLowerCase())

/** The rule antd's select filters with. */
function optionFilter({ filterOption, optionFilterProp, showSearch }) {
  const search = typeof showSearch === 'object' ? showSearch : {}
  const rule = filterOption ?? search.filterOption
  const prop = optionFilterProp ?? search.optionFilterProp ?? 'value'
  if (rule === false) return () => true
  if (typeof rule === 'function') return rule
  return (input, option) => contains(option[prop], input)
}

function OptionRows({ options, isSelected, onPick, empty }) {
  const { t } = useLang()
  const shown = options.slice(0, MAX_ROWS)
  if (!shown.some((o) => !o.heading)) return empty ?? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
  return (
    <div className="sheet-rows">
      {shown.map((o) =>
        o.heading ? (
          <div key={o.key} className="sheet-heading">
            {o.heading}
          </div>
        ) : (
          <SheetRow key={String(o.value)} label={o.label ?? o.value} selected={isSelected(o)} disabled={o.disabled} onClick={() => onPick(o)} check />
        ),
      )}
      {options.length > MAX_ROWS && <div className="sheet-heading">{t('sheet_more', { n: options.length - MAX_ROWS })}</div>}
    </div>
  )
}

function PhoneSelect({ afterClose, ...props }) {
  const { t } = useLang()
  const { value, options, onChange, onSelect, onSearch, onClear, mode, labelInValue, allowClear, showSearch, loading, notFoundContent } = props
  const field = useRef(null)
  const [title, setTitle] = useState(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [run, afterOpenChange] = useChosen(afterClose)
  const multiple = mode === 'multiple'
  const list = flat(options)
  const searchable = !!onSearch || ((showSearch || multiple) && list.length > SEARCH_FROM)
  const matches = optionFilter(props)
  const rows = text.trim() ? list.filter((o) => !o.heading && matches(text, o)) : list

  const chosen = multiple ? value || [] : value === undefined || value === null ? [] : [value]
  const keyOf = (v) => (labelInValue ? v?.value : v)
  const isSelected = (o) => chosen.some((v) => keyOf(v) === o.value)
  const asValue = (o) => (labelInValue ? { value: o.value, label: o.label } : o.value)

  const search = (next) => {
    setText(next)
    onSearch?.(next)
  }
  const show = () => {
    setTitle(fieldTitle(field.current?.nativeElement, props))
    setText('')
    setOpen(true)
  }
  const pick = (o) => {
    if (!multiple) {
      setOpen(false)
      if (isSelected(o)) return
      run(() => {
        onChange?.(asValue(o), o)
        onSelect?.(asValue(o), o)
      })
      return
    }
    const next = isSelected(o) ? chosen.filter((v) => keyOf(v) !== o.value) : [...chosen, asValue(o)]
    onChange?.(next, next.map((v) => list.find((x) => x.value === keyOf(v)) || {}))
  }
  const clear = () => {
    if (!multiple) setOpen(false)
    onChange?.(multiple ? [] : undefined, multiple ? [] : undefined)
    onClear?.()
  }

  return (
    <>
      <AntSelect {...props} ref={field} showSearch={false} onSearch={undefined} filterOption={undefined} optionFilterProp={undefined} notFoundContent="" open={false} onOpenChange={(next) => next && !props.disabled && show()} />
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={title || t('sheet_choose')}
        afterOpenChange={afterOpenChange}
        footer={
          multiple && (
            <Button type="primary" onClick={() => setOpen(false)}>
              {chosen.length ? t('sheet_done_n', { n: chosen.length }) : t('done')}
            </Button>
          )
        }
      >
        {searchable && <Input allowClear className="sheet-search" prefix={<SearchOutlined />} enterKeyHint="search" value={text} placeholder={t('sheet_search')} onChange={(e) => search(e.target.value)} />}
        <div className="sheet-scroll">
          {allowClear && chosen.length > 0 && (
            <div className="sheet-rows">
              <SheetRow icon={<CloseCircleOutlined />} label={t('sheet_clear')} onClick={clear} />
              <hr />
            </div>
          )}
          {loading && !rows.length ? <Spin className="sheet-spin" /> : <OptionRows options={rows} isSelected={isSelected} onPick={pick} empty={text.trim() || !onSearch ? notFoundContent || undefined : <div className="sheet-heading">{t('sheet_type_to_search')}</div>} />}
        </div>
      </Sheet>
    </>
  )
}

/** `afterClose`: see useChosen. */
export function Select({ afterClose, ...props }) {
  return usePhone() ? <PhoneSelect {...props} afterClose={afterClose} /> : <AntSelect {...props} />
}

/** A text with suggestions: typed in the sheet, with the suggestions under it. */
function PhoneAutoComplete({ ref, value, options = [], onChange, onSelect, onSearch, onBlur, filterOption, allowClear, popupMatchSelectWidth: _width, ...props }) {
  const { t } = useLang()
  const field = useRef(null)
  const typed = useRef(null)
  const picked = useRef(false)
  // Every suggestion shows until something is typed: the value there now is not a search
  const [typing, setTyping] = useState(false)
  const [title, setTitle] = useState(null)
  const [open, setOpen] = useState(false)
  // The page's latest handler, once what was typed has reached it
  const blur = useRef(onBlur)
  useEffect(() => {
    blur.current = onBlur
  })

  const show = () => {
    if (props.disabled) return
    picked.current = false
    setTyping(false)
    setTitle(fieldTitle(field.current?.input, props))
    setOpen(true)
  }
  useImperativeHandle(ref, () => ({ focus: show }))

  const matches = filterOption === true ? (input, o) => contains(o.value, input) : typeof filterOption === 'function' ? filterOption : () => true
  const rows = typing && value ? options.filter((o) => matches(String(value), o)) : options
  const type = (text) => {
    setTyping(true)
    onChange?.(text)
    onSearch?.(text)
  }
  const pick = (o) => {
    picked.current = true
    onChange?.(o.value, o)
    onSelect?.(o.value, o)
    setOpen(false)
  }

  return (
    <>
      <Input {...props} ref={field} value={value ?? ''} readOnly onClick={show} />
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={title || t('sheet_choose')}
        afterOpenChange={(now) => {
          if (now) typed.current?.focus({ cursor: 'end' })
          else if (!picked.current) blur.current?.()
        }}
        footer={
          <Button type="primary" onClick={() => setOpen(false)}>
            {t('done')}
          </Button>
        }
      >
        <Input ref={typed} allowClear={allowClear ?? true} size="large" className="sheet-search" enterKeyHint="done" value={value ?? ''} maxLength={props.maxLength} placeholder={props.placeholder} onChange={(e) => type(e.target.value)} onPressEnter={() => setOpen(false)} />
        {rows.length > 0 && (
          <div className="sheet-scroll">
            <OptionRows options={rows} isSelected={(o) => o.value === value} onPick={pick} />
          </div>
        )}
      </Sheet>
    </>
  )
}

export function AutoComplete(props) {
  return usePhone() ? <PhoneAutoComplete {...props} /> : <AntAutoComplete {...props} />
}

/* ---------- Dates */

function PhoneDatePicker(props) {
  const { t, dir } = useLang()
  const { value, onChange, allowClear = true, disabledDate } = props
  const field = useRef(null)
  const [title, setTitle] = useState(null)
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => value || dayjs())
  const show = () => {
    setTitle(fieldTitle(field.current?.nativeElement, props))
    setMonth(value || dayjs())
    setOpen(true)
  }
  const pick = (date) => {
    setOpen(false)
    onChange?.(date, date ? date.format('YYYY-MM-DD') : '')
  }
  const [Back, Ahead] = dir === 'rtl' ? [RightOutlined, LeftOutlined] : [LeftOutlined, RightOutlined]
  const move = (n, unit) => () => setMonth((m) => m.add(n, unit))

  return (
    <>
      <AntDatePicker {...props} ref={field} inputReadOnly open={false} onOpenChange={(next) => next && show()} />
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={title || t('sheet_choose')}
        footer={
          <>
            {allowClear && value && <Button onClick={() => pick(null)}>{t('sheet_clear')}</Button>}
            <Button type="primary" disabled={disabledDate?.(dayjs())} onClick={() => pick(dayjs())}>
              {t('today')}
            </Button>
          </>
        }
      >
        <div className="sheet-month">
          <Button type="text" icon={<Back />} aria-label={t('sheet_month_before')} onClick={move(-1, 'month')} />
          <span className="sheet-month-name" dir="ltr">
            {month.format('YYYY / MM')}
          </span>
          <Button type="text" icon={<Ahead />} aria-label={t('sheet_month_after')} onClick={move(1, 'month')} />
        </div>
        <div className="sheet-month sheet-years">
          {[-1, 1].map((n) => (
            <Button key={n} size="small" type="text" onClick={move(n, 'year')}>
              {month.year() + n}
            </Button>
          ))}
        </div>
        <Calendar
          fullscreen={false}
          value={month}
          disabledDate={disabledDate}
          headerRender={() => null}
          onSelect={(date, { source }) => source === 'date' && pick(date)}
          className={value && value.isSame(month, 'month') ? '' : 'sheet-no-choice'}
        />
      </Sheet>
    </>
  )
}

export function DatePicker(props) {
  return usePhone() ? <PhoneDatePicker {...props} /> : <AntDatePicker {...props} />
}
DatePicker.RangePicker = AntDatePicker.RangePicker
