import axios from 'axios'
import { isOffline, setOfflineState } from './offline'

const TOKEN_KEY = 'repo_token'

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
}

const api = axios.create({
  baseURL: '/api',
  headers: { Accept: 'application/json' },
})

api.interceptors.request.use((config) => {
  const token = tokenStore.get()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

/**
 * Answers from the phone's saved copy carry these headers (see sw.js); any answer from the server
 * means the phone is back on it, with nothing waiting to be synced.
 */
function noteOffline(res) {
  const headers = res.headers || {}
  if (headers['x-repo-offline']) setOfflineState({ offline: true, changes: Number(headers['x-repo-changes'] || 0), server: headers['x-repo-server'] === '1', manual: headers['x-repo-manual'] === '1' })
  else setOfflineState({ offline: false, changes: 0, server: true, manual: false })
}

api.interceptors.response.use(
  (res) => {
    noteOffline(res)
    return res
  },
  (error) => {
    if (error.response) noteOffline(error.response)
    // A change (or anything not in the copy) while offline: say why instead of "Network Error"
    else if (isOffline()) error.message = 'offline_no_edit'
    if (error.response?.status === 401 && tokenStore.get()) {
      tokenStore.clear()
      window.dispatchEvent(new Event('auth:expired'))
    }
    return Promise.reject(error)
  },
)

/** First validation message from a Laravel error response (a translation key or text). */
export function errorKey(error) {
  const data = error?.response?.data
  if (data?.errors) return Object.values(data.errors)[0]?.[0]
  return data?.message || error?.message
}

/** Link printed inside the QR code for a serial number (an accessory without one gets the system's address). */
export function equipmentUrl(settings, serial) {
  const base = (settings?.base_url || window.location.origin).replace(/\/+$/, '')
  return serial ? `${base}/eq/${encodeURIComponent(serial)}` : base
}

/** Link printed inside the QR code on a box label. */
export function boxUrl(settings, number) {
  const base = (settings?.base_url || window.location.origin).replace(/\/+$/, '')
  return `${base}/box/${encodeURIComponent(number)}`
}

export default api
