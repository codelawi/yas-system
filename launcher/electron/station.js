// The print station's printer. Edge and Chrome print silently (--kiosk-printing) on the printer
// their print window last used, kept in the profile's Preferences file; with no such printer, on
// the computer's default printer. The printer chosen in the launcher is written there before the
// station opens.
import fs from 'node:fs'
import path from 'node:path'

/** The print window's remembered state (a JSON text inside the JSON file), with `printer` first. */
export function stickyState(current, printer) {
  let state = {}
  try {
    state = JSON.parse(current || '{}') || {}
  } catch {
    state = {}
  }
  const others = (state.recentDestinations || []).filter((d) => d && d.id !== printer)
  const chosen = { id: printer, origin: 'local', account: '', capabilities: '', displayName: printer, extensionId: '', extensionName: '' }
  return JSON.stringify({ ...state, version: 2, recentDestinations: [chosen, ...others].slice(0, 3), selectedDestinationId: printer })
}

/** Writes the chosen printer into the station profile (the browser must be closed: it rewrites the file). */
export function setStationPrinter(profile, printer) {
  const file = path.join(profile, 'Default', 'Preferences')
  let prefs = {}
  try {
    prefs = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    prefs = {} // a new profile: the browser adds the rest
  }
  prefs.printing = prefs.printing || {}
  prefs.printing.print_preview_sticky_settings = prefs.printing.print_preview_sticky_settings || {}
  const sticky = prefs.printing.print_preview_sticky_settings
  const next = stickyState(sticky.appState, printer)
  if (next === sticky.appState) return false
  sticky.appState = next
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(prefs))
  return true
}

/** A test page for the chosen printer (A5, as the vouchers). */
export function testPageHtml({ title, lines, dir }) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  return `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><style>
@page { size: A5; margin: 12mm; }
body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #111; }
h1 { font-size: 22px; border-bottom: 2px solid #111; padding-bottom: 6px; }
p { font-size: 14px; line-height: 1.7; }
.box { border: 1px dashed #555; height: 60mm; margin-top: 10mm; display: flex; align-items: center; justify-content: center; font-size: 13px; color: #555; }
</style></head><body><h1>${esc(title)}</h1>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}<div class="box">A5</div></body></html>`
}
