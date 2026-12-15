import { useEffect, useRef } from 'react'
import api from './api'

/** How often open screens ask whether something changed (ms): while changes come, and when nothing happens. */
const POLL_MS = 1500
const QUIET_MS = 4000
/** Without a change for this long, a screen asks less often. */
const QUIET_AFTER = 30000

/**
 * Live updates without any extra server: asks `url` for the current revision again and again, and
 * calls `onChange` when it differs from `known.current` (the caller sets it after each load).
 * Each question waits for the answer to the one before, and a slow server is asked less often.
 * Pauses while the tab is hidden and checks at once when it is shown again; does nothing without a url.
 */
export default function useRevisionPoll(url, known, onChange) {
  const callback = useRef(onChange)
  callback.current = onChange

  useEffect(() => {
    if (!url) return undefined
    let stopped = false
    let busy = false
    let timer = null
    let changedAt = Date.now()
    const plan = (took = 0) => {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(check, Math.min(15000, Math.max(Date.now() - changedAt > QUIET_AFTER ? QUIET_MS : POLL_MS, took * 4)))
    }
    const check = async () => {
      if (stopped || busy || document.visibilityState !== 'visible') return
      busy = true
      const asked = Date.now()
      let took = 0
      try {
        const { data } = await api.get(url)
        took = Date.now() - asked
        if (!stopped && data.revision !== known.current) {
          known.current = data.revision
          changedAt = Date.now()
          await callback.current()
        }
      } catch {
        /* the server is busy or out of reach: try again next time */
        took = Date.now() - asked
      } finally {
        busy = false
        plan(took)
      }
    }
    plan()
    document.addEventListener('visibilitychange', check)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [url, known])
}
