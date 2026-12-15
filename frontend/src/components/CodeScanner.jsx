import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Progress, Segmented, Slider } from 'antd'
import {
  ArrowLeftOutlined,
  CameraOutlined,
  CheckOutlined,
  CloseOutlined,
  FontSizeOutlined,
  PlayCircleOutlined,
  QrcodeOutlined,
  ReloadOutlined,
  ThunderboltFilled,
  ThunderboltOutlined,
} from '@ant-design/icons'
import { useLang } from '../i18n'
import { canUseLiveCamera, centerSquare, decodeFile, decodeRegion } from '../barcode'
import { cropLine } from '../ocr/capture'
import { cleanLine, knownInLine } from '../ocr/text'
import useTextReader from './useTextReader'
import TextPickModal from './TextPickModal'

/** Pause after a code is read, so the same code is not sent again at once. */
const PAUSE_MS = 1200
/** A code still in front of the camera is not used again until it has been out of sight this long. */
const SAME_CODE_MS = 2500
/** An answer leaves the screen by itself after this long. */
const FEEDBACK_MS = { success: 3500, warning: 5500, error: 5500 }
/** "Read, working on it" stays at least this long, so it can be noticed when the answer is quick. */
const WORKING_MIN_MS = 600
/** Work longer than this says it is still going on. */
const WORKING_LONG_MS = 2500
/** Camera settings: the sharpest picture first, plain settings if the phone refuses or shows black. */
const CONSTRAINTS = {
  high: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
  basic: { facingMode: { ideal: 'environment' } },
}
/** Size of the aiming square, as a part of the shorter side of the picture. */
const AIM = 0.6
/** The last mode used (codes or text) is kept on the phone. */
const MODE_KEY = 'scanner-mode'

function savedMode() {
  try {
    return localStorage.getItem(MODE_KEY) === 'text' ? 'text' : 'code'
  } catch {
    return 'code'
  }
}

/**
 * Full-screen camera that reads QR and Data Matrix codes again and again.
 * `onCode(text, { source, photo })` is called for each new code and may return a promise of
 * { type, text } to show for a few seconds (type: success | warning | error), or
 * { type: 'choice', text, choices: [{ key, title, text, run }], none } to choose from (run answers as
 * onCode does). Until it answers the picture is covered, the camera still running behind it: the
 * code is read and the hand can rest (`busyText` says what is being done). On plain http the live camera is not
 * allowed, so a "take a photo" button opens the phone's own camera instead.
 *
 * Text mode (the bar at the bottom) reads printed or engraved text instead, for equipment with
 * no code: the lines found are outlined on the picture, a tap freezes it, and a tap on a line
 * asks to confirm it. Then onCode gets the text with source 'text' and a photo of the line.
 */
export default function CodeScanner({ open, onClose, onCode, title, textMode = true, topExtra = null, busyText = null }) {
  const { t } = useLang()
  const video = useRef(null)
  const canvas = useRef(null)
  const photo = useRef(null)
  const track = useRef(null)
  const busy = useRef(false)
  const last = useRef({ text: '', at: 0 })
  const [live] = useState(canUseLiveCamera)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [working, setWorking] = useState(null) // { text, long }: a code was read and is being dealt with
  const [choice, setChoice] = useState(null)
  const choosing = useRef(false)
  const opening = useRef(0) // counts openings, so an answer for a closed camera is not shown in the next
  const [zoom, setZoom] = useState(null) // { min, max, step, value, hardware }
  const [torch, setTorch] = useState(null) // null = not available
  const [reading, setReading] = useState(false)
  const [status, setStatus] = useState('starting') // starting | tap | running
  const [attempt, setAttempt] = useState(0) // bumped by "try again" to restart the camera
  const [mode, setModeState] = useState(() => (textMode ? savedMode() : 'code')) // code | text
  const [pick, setPick] = useState(null) // the line being confirmed: { id, text, photo, photoUrl }
  const [videoSize, setVideoSize] = useState(null) // { w, h } of the camera picture
  const liveOverlay = useRef(null)
  // Read inside the camera loop without restarting the camera
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const onCodeRef = useRef(onCode)
  onCodeRef.current = onCode
  const modeRef = useRef(mode)
  modeRef.current = mode

  const setMode = (value) => {
    setModeState(value)
    setFeedback(null)
    try {
      localStorage.setItem(MODE_KEY, value)
    } catch {
      /* private browsing: not remembered */
    }
  }

  const digitalZoom = zoom && !zoom.hardware ? zoom.value : 1

  const onPick = useCallback(async (line, frozenCanvas) => {
    const photo = await cropLine(frozenCanvas, line.box).catch(() => null)
    setPick({ id: Date.now(), text: cleanLine(line.text), photo, photoUrl: photo ? URL.createObjectURL(photo) : null })
  }, [])

  const reader = useTextReader({
    active: open && mode === 'text',
    video,
    running: live && !error && status === 'running',
    zoom: digitalZoom,
    onPick,
  })

  // A new camera starts clean
  useEffect(() => {
    if (!open) return undefined
    return () => {
      opening.current++
      last.current = { text: '', at: 0 }
      busy.current = false
      choosing.current = false
      setWorking(null)
      setChoice(null)
      setFeedback(null)
    }
  }, [open])

  // An answer goes by itself after a few seconds
  useEffect(() => {
    if (!feedback) return undefined
    const timer = setTimeout(() => setFeedback(null), FEEDBACK_MS[feedback.type] ?? FEEDBACK_MS.error)
    return () => clearTimeout(timer)
  }, [feedback])

  /** Covers the picture while `job` runs, then shows its answer. */
  const work = useCallback(async (text, job) => {
    const mine = opening.current
    const started = Date.now()
    busy.current = true
    setFeedback(null)
    setWorking({ text, long: false })
    const long = setTimeout(() => setWorking((w) => w && { ...w, long: true }), WORKING_LONG_MS)
    let result = null
    try {
      result = await job()
      const left = WORKING_MIN_MS - (Date.now() - started)
      if (result && left > 0) await new Promise((resolve) => setTimeout(resolve, left))
    } finally {
      clearTimeout(long)
      if (mine === opening.current) {
        setWorking(null)
        choosing.current = result?.type === 'choice'
        setChoice(choosing.current ? result : null)
        if (result && !choosing.current) {
          setFeedback(result)
          if (result.type !== 'success') navigator.vibrate?.([80, 60, 80])
        }
        // The code is probably still in front of the camera
        last.current = { ...last.current, at: Date.now() }
        setTimeout(() => {
          if (mine === opening.current && !choosing.current) busy.current = false
        }, PAUSE_MS)
      }
    }
  }, [])

  const handleText = useCallback(
    async (text, extra = { source: 'code' }) => {
      const now = Date.now()
      const still = text === last.current.text && now - last.current.at < SAME_CODE_MS
      last.current = { text, at: now }
      if (still) return
      navigator.vibrate?.(60)
      await work(text, () => onCodeRef.current(text, extra))
    },
    [work],
  )

  /** One of the choices, or none of them (run is then what `none` does, if anything). */
  const choose = (run) => {
    choosing.current = false
    setChoice(null)
    if (run) return work(last.current.text, run)
    last.current = { ...last.current, at: Date.now() }
    busy.current = false
    return null
  }

  // Start the camera at the highest quality the phone gives, and read frames until closed
  useEffect(() => {
    if (!open || !live) return undefined
    let stopped = false
    let stream = null
    let frame = 0

    const stopStream = () => {
      stream?.getTracks().forEach((tr) => tr.stop())
      stream = null
      track.current = null
    }

    /** True once the video shows real frames; false if it stays black for `ms`. */
    const waitForFrames = async (el, ms) => {
      const until = Date.now() + ms
      while (!stopped && Date.now() < until) {
        if (el.readyState >= 2 && el.videoWidth > 0 && el.currentTime > 0) return true
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return false
    }

    /** Opens the camera: the highest quality first, then plain settings if the phone can't (or shows black). */
    const start = async (quality = 'high') => {
      setError(null)
      setStatus('starting')
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: CONSTRAINTS[quality] })
      } catch (e) {
        if (stopped) return
        if (quality === 'high' && e?.name !== 'NotAllowedError' && e?.name !== 'SecurityError') return start('basic')
        setError({ key: e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'camera_denied' : 'camera_failed', detail: e?.name || String(e) })
        return
      }
      if (stopped) {
        stopStream()
        return
      }

      const el = video.current
      if (!el) {
        stopStream()
        return
      }
      // iPhone plays a camera video only when it is muted and inline
      el.muted = true
      el.setAttribute('muted', '')
      el.setAttribute('playsinline', '')
      el.srcObject = stream
      let playing = true
      try {
        await el.play()
      } catch {
        // The browser wants a tap before playing: show a button for it
        playing = false
        setStatus('tap')
      }
      const ok = await waitForFrames(el, playing ? 5000 : 120000)
      if (stopped) return
      if (!ok) {
        stopStream()
        if (quality === 'high') return start('basic')
        setError({ key: 'camera_black', detail: 'no frames' })
        return
      }
      setStatus('running')
      setVideoSize({ w: el.videoWidth, h: el.videoHeight })

      const [videoTrack] = stream.getVideoTracks()
      track.current = videoTrack
      const caps = videoTrack.getCapabilities?.() || {}
      try {
        if (caps.focusMode?.includes('continuous')) await videoTrack.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })
      } catch {
        /* the phone keeps its own focus */
      }
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        // Start a little zoomed in: holding the phone further away keeps small codes in focus
        const value = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 2))
        try {
          await videoTrack.applyConstraints({ advanced: [{ zoom: value }] })
        } catch {
          /* keep 1x */
        }
        setZoom({ min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1, value, hardware: true })
      } else {
        // No camera zoom (e.g. iPhone): zoom the picture and read the middle part at full detail
        setZoom({ min: 1, max: 4, step: 0.1, value: 1.5, hardware: false })
      }
      setTorch(caps.torch ? false : null)
      loop()
    }

    const loop = async () => {
      while (!stopped) {
        const el = video.current
        if (!busy.current && modeRef.current === 'code' && el && el.readyState >= 2 && el.videoWidth) {
          const w = el.videoWidth
          const h = el.videoHeight
          const digital = zoomRef.current && !zoomRef.current.hardware ? zoomRef.current.value : 1
          // Mostly the aiming square at full detail (small engraved codes); sometimes the whole picture (big codes).
          // Codes almost the colour of their surface are boosted, half size and full size on alternate frames.
          const faint = frame % 2 ? 'full' : 'half'
          const attempt =
            frame % 3 === 2 && digital === 1
              ? { max: 1280, faint }
              : { crop: centerSquare(w, h, (frame % 3 === 1 ? AIM : AIM * 0.7) / digital), max: 1200, faint }
          frame += 1
          try {
            const text = await decodeRegion(el, w, h, canvas.current, attempt)
            if (text && !stopped) await handleText(text)
          } catch {
            /* a bad frame: try the next one */
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
    }

    start()
    return () => {
      stopped = true
      stopStream()
      setTorch(null)
      setZoom(null)
      setFeedback(null)
      setStatus('starting')
    }
  }, [open, live, handleText, attempt])

  const changeZoom = async (value) => {
    setZoom((z) => ({ ...z, value }))
    if (zoom?.hardware) {
      try {
        await track.current?.applyConstraints({ advanced: [{ zoom: value }] })
      } catch {
        /* keep the previous zoom */
      }
    }
  }

  const toggleTorch = async () => {
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: !torch }] })
      setTorch(!torch)
    } catch {
      setTorch(null)
    }
  }

  const onPhoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (mode === 'text') {
      setFeedback(null)
      reader.readPhoto(file).catch(() => setFeedback({ type: 'error', text: t('scan_failed') }))
      return
    }
    setReading(true)
    setFeedback(null)
    try {
      const text = await decodeFile(file)
      if (text) {
        last.current = { text: '', at: 0 } // a photo is always a deliberate scan
        await handleText(text)
      } else {
        navigator.vibrate?.([80, 60, 80])
        setFeedback({ type: 'error', text: t('scan_failed') })
      }
    } catch {
      setFeedback({ type: 'error', text: t('scan_failed') })
    } finally {
      setReading(false)
    }
  }

  const closePick = () => {
    if (pick?.photoUrl) URL.revokeObjectURL(pick.photoUrl)
    setPick(null)
  }

  /** The confirmed line: used, then back to the live camera for the next one. */
  const addPick = async (text) => {
    const photo = pick?.photo
    closePick()
    reader.unfreeze()
    last.current = { text: '', at: 0 } // always a deliberate choice
    await handleText(text, { source: 'text', photo })
  }

  /** A tap on the live picture in text mode freezes it (the tapped line is picked when it can be). */
  const onViewTap = (e) => {
    if (mode !== 'text' || reader.frozen || reader.engine.status !== 'ready' || status !== 'running') return
    let point = null
    const svg = liveOverlay.current
    const matrix = svg?.getScreenCTM?.()
    if (matrix) {
      const p = svg.createSVGPoint()
      p.x = e.clientX
      p.y = e.clientY
      const inVideo = p.matrixTransform(matrix.inverse())
      point = [inVideo.x, inVideo.y]
    }
    reader.freeze(point)
  }

  const lineClass = (line) => (knownInLine(cleanLine(line.text), reader.index) ? 'ocr-line is-known' : 'ocr-line')

  if (!open) return null

  const textOn = mode === 'text'
  const frozen = reader.frozen

  // On the page body, above everything (the phone layout's sliding pages would carry it along)
  return createPortal(
    <div className={`code-scanner${topExtra ? ' has-extra' : ''}`} role="dialog" aria-label={title || t('scan_title')}>
      <div className="code-scanner-top">
        <span className="code-scanner-title">{title || t('scan_title')}</span>
        <Button shape="circle" size="large" icon={<CloseOutlined />} onClick={onClose} aria-label={t('close')} />
        {topExtra && <div className="code-scanner-top-extra">{topExtra}</div>}
      </div>

      {live && !error ? (
        <div className={`code-scanner-view${textOn ? ' is-text' : ''}`} onClick={onViewTap}>
          <video ref={video} playsInline muted autoPlay style={{ transform: `scale(${digitalZoom})` }} />
          {textOn && status === 'running' && videoSize && (
            <svg
              ref={liveOverlay}
              className="ocr-overlay"
              viewBox={`0 0 ${videoSize.w} ${videoSize.h}`}
              preserveAspectRatio="xMidYMid slice"
              style={{ transform: `scale(${digitalZoom})` }}
            >
              {/* Moved with the camera on every frame (its transform is set by the reader) */}
              <g ref={reader.liveGroup}>
                {!frozen && reader.liveLines.map((line, i) => <polygon key={i} className={lineClass(line)} points={line.box.map((p) => p.join(',')).join(' ')} />)}
              </g>
            </svg>
          )}
          {!textOn && status === 'running' && <div className="code-scanner-aim" />}
          {status === 'running' && !frozen && <div className="code-scanner-hint">{textOn ? t('ocr_hint_live') : t('scanner_hint')}</div>}
          {status === 'starting' && <div className="code-scanner-status">{t('camera_starting')}</div>}
          {status === 'tap' && (
            <div className="code-scanner-status">
              <Button type="primary" size="large" icon={<PlayCircleOutlined />} onClick={() => video.current?.play().catch(() => {})}>
                {t('camera_tap_start')}
              </Button>
            </div>
          )}
          {textOn && status === 'running' && <OcrEngineStatus engine={reader.engine} onRetry={reader.retry} />}
        </div>
      ) : (
        <div className="code-scanner-view code-scanner-nolive">
          <p>{error ? t(error.key) : textOn ? t('ocr_http_hint') : t('scanner_http_hint')}</p>
          {error?.detail && <p className="code-scanner-detail" dir="ltr">{error.detail}</p>}
          <Button type="primary" size="large" icon={<CameraOutlined />} loading={reading} onClick={() => photo.current?.click()}>
            {t('scan_photo')}
          </Button>
          {error && (
            <Button size="large" icon={<ReloadOutlined />} onClick={() => setAttempt((a) => a + 1)}>
              {t('try_again')}
            </Button>
          )}
          {textOn && <OcrEngineStatus inline engine={reader.engine} onRetry={reader.retry} />}
        </div>
      )}
      {textOn && frozen && (
        <div className="ocr-frozen">
          <img src={frozen.url} alt="" />
          <svg viewBox={`0 0 ${frozen.width} ${frozen.height}`} preserveAspectRatio="xMidYMid meet">
            {frozen.lines.map((line, i) => (
              <polygon
                key={i}
                className={`${lineClass(line)} is-pickable`}
                points={line.box.map((p) => p.join(',')).join(' ')}
                onClick={() => !frozen.reading && onPick(line, frozen.canvas)}
              />
            ))}
          </svg>
          <div className="code-scanner-hint">
            {frozen.reading && <span className="code-scanner-spin is-small" />}
            {frozen.reading ? t('ocr_reading') : frozen.lines.length ? t('ocr_hint_pick') : t('ocr_none')}
          </div>
        </div>
      )}
      <input ref={photo} type="file" accept="image/*" capture="environment" hidden onChange={onPhoto} />
      <canvas ref={canvas} hidden />

      {working && (
        <div className="code-scanner-working" role="status">
          <span className="code-scanner-spin">
            <CheckOutlined />
          </span>
          <b>{t('scanner_read')}</b>
          <bdi className="code-scanner-working-code" dir="ltr">
            {working.text.length > 60 ? `${working.text.slice(0, 60)}…` : working.text}
          </bdi>
          <span>{t(working.long ? 'scanner_working_long' : busyText || 'scanner_working')}</span>
        </div>
      )}
      {choice && (
        <div className="code-scanner-working">
          <div className="code-scanner-choice">
            <b>{choice.text}</b>
            <div className="code-scanner-choices">
              {choice.choices.map((c) => (
                <button key={c.key} type="button" onClick={() => choose(c.run)}>
                  <bdi dir="ltr">{c.title}</bdi>
                  {c.text && <span>{c.text}</span>}
                </button>
              ))}
            </div>
            {choice.none && (
              <Button block size="large" onClick={() => choose(choice.none.run)}>
                {choice.none.label}
              </Button>
            )}
            <Button block size="large" type="text" onClick={() => choose(null)}>
              {t('scanner_none_of_them')}
            </Button>
          </div>
        </div>
      )}

      <div className="code-scanner-bottom">
        {feedback && <div className={`code-scanner-feedback is-${feedback.type}`}>{feedback.text}</div>}
        {frozen ? (
          <div className="code-scanner-controls">
            <Button size="large" block icon={<ArrowLeftOutlined />} onClick={reader.unfreeze}>
              {t('ocr_back_to_camera')}
            </Button>
          </div>
        ) : (
          live &&
          !error && (
            <div className="code-scanner-controls">
              {zoom && (
                <div className="code-scanner-zoom">
                  <span>{zoom.value.toFixed(1)}×</span>
                  <Slider min={zoom.min} max={zoom.max} step={zoom.step} value={zoom.value} onChange={changeZoom} tooltip={{ open: false }} />
                </div>
              )}
              <Button shape="circle" size="large" icon={<CameraOutlined />} loading={reading} onClick={() => photo.current?.click()} aria-label={t('scan_photo')} />
              {torch !== null && (
                <Button shape="circle" size="large" icon={torch ? <ThunderboltFilled /> : <ThunderboltOutlined />} onClick={toggleTorch} aria-label={t('torch')} />
              )}
            </div>
          )
        )}
        {textMode && !frozen && (
          <Segmented
            block
            size="large"
            className="code-scanner-modes"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'code', label: t('scan_mode_code'), icon: <QrcodeOutlined /> },
              { value: 'text', label: t('scan_mode_text'), icon: <FontSizeOutlined /> },
            ]}
          />
        )}
      </div>
      <TextPickModal key={pick?.id || 'none'} pick={pick} index={reader.index} onAdd={addPick} onCancel={closePick} />
    </div>,
    document.body,
  )
}

/** Downloading the text reader (first time only), or why it failed. */
function OcrEngineStatus({ engine, onRetry, inline = false }) {
  const { t } = useLang()
  const className = inline ? 'ocr-engine-status is-inline' : 'code-scanner-status ocr-engine-status'
  if (engine.status === 'loading') {
    return (
      <div className={className}>
        <div>
          <p>{t('ocr_loading')}</p>
          <Progress percent={Math.round(engine.progress * 100)} size="small" strokeColor="#fff" />
        </div>
      </div>
    )
  }
  if (engine.status === 'failed') {
    return (
      <div className={className} onClick={(e) => e.stopPropagation()}>
        <div>
          <p>{t('ocr_failed')}</p>
          <Button size="large" icon={<ReloadOutlined />} onClick={onRetry}>
            {t('try_again')}
          </Button>
        </div>
      </div>
    )
  }
  return null
}
