// m.youtube enters fullscreen on its own when the video is swiped up, and
// leaves it when swiped down. Chromium browsers then rotate through
// screen.orientation.lock, which the WebView lacks, so the native shell would
// keep portrait. Mark the swipe as an explicit request, like the fullscreen
// button, so onShowCustomView rotates to landscape. The listeners only observe:
// triggering fullscreen here as well makes YouTube toggle it twice.

// YouTube's own threshold, in CSS px.
const SWIPE_THRESHOLD_PX = 100
const VERTICAL_DOMINANCE_RATIO = 1.2

const IGNORED_TARGET_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[role="slider"]',
  '[role="menuitem"]',
  '[role="listbox"]',
  '.ytPlayerProgressBarHost',
  '.ytChapteredProgressBarHost',
  '.ytp-progress-bar',
  '.ytp-progress-list',
  '.ytm-progress-bar',
  '.progress-bar-line',
  '.progress-bar-background',
  '.progress-bar',
  'ytm-engagement-panel-section-list-renderer',
  'ytm-bottom-sheet-renderer',
  'bottom-sheet-container',
  'tp-yt-paper-dialog',
  'ytm-confirm-dialog-renderer',
  '[role="dialog"]',
  '#shorts-player',
].join(', ')

const PLAYER_SELECTOR = '#player-container-id, #movie_player, ytm-player'

interface GestureState {
  startX: number
  startY: number
  watchHref: string
  cancelled: boolean
}

function getFullscreenElement(doc: Document): Element | null {
  return doc.fullscreenElement || (doc as unknown as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement || null
}

function isGesturesBlocked(doc: Document): boolean {
  if (doc.location?.hostname === 'music.youtube.com') return true
  if (doc.location?.pathname !== '/watch') return true
  if (doc.documentElement?.classList.contains('_nou_native_mini')) return true
  if (doc.getElementById('_nou_lock_overlay') || doc.getElementById('_nou_fs_panel')) return true
  return false
}

export function attachPlayerGestureListeners(doc: Document, win: Window) {
  let gesture: GestureState | null = null

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      if (gesture) gesture.cancelled = true
      return
    }
    gesture = null
    if (isGesturesBlocked(doc) || getFullscreenElement(doc)) return

    const touch = event.touches[0]
    const rawTarget = event.target as { closest?: unknown; parentElement?: Element | null } | null
    const target =
      rawTarget && typeof rawTarget.closest === 'function'
        ? (rawTarget as Element)
        : (rawTarget?.parentElement ?? null)
    if (!target || target.closest(IGNORED_TARGET_SELECTOR) || !target.closest(PLAYER_SELECTOR)) return

    gesture = {
      startX: touch.clientX,
      startY: touch.clientY,
      watchHref: doc.location?.href ?? '',
      cancelled: false,
    }
  }

  const onTouchEnd = (event: TouchEvent) => {
    const current = gesture
    gesture = null
    if (!current || current.cancelled || event.changedTouches.length !== 1) return
    if (isGesturesBlocked(doc) || (doc.location?.href ?? '') !== current.watchHref) return

    const touch = event.changedTouches[0]
    const dx = touch.clientX - current.startX
    const dy = touch.clientY - current.startY
    if (Math.abs(dy) <= Math.abs(dx) * VERTICAL_DOMINANCE_RATIO) return
    if (dy > -SWIPE_THRESHOLD_PX) return

    // Capture phase, so this runs before YouTube's handler requests fullscreen.
    const intentAt = Date.now()
    win.NouTubeFsIntent = intentAt
    // YouTube may have ignored the swipe; don't let the mark outlive it.
    setTimeout(() => {
      if (win.NouTubeFsIntent === intentAt && !getFullscreenElement(doc)) {
        win.NouTubeFsIntent = 0
      }
    }, 500)
  }

  const onTouchCancel = () => {
    gesture = null
  }

  doc.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
  doc.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
  doc.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true })

  return () => {
    doc.removeEventListener('touchstart', onTouchStart, { capture: true })
    doc.removeEventListener('touchend', onTouchEnd, { capture: true })
    doc.removeEventListener('touchcancel', onTouchCancel, { capture: true })
  }
}

export function isPlayerGesturesSupported(win: Window, doc: Document): boolean {
  if (win.NouTubeIOS) {
    return Boolean(doc.fullscreenEnabled)
  }
  return Boolean(win.isAndroid)
}

export function installPlayerGestures() {
  if (!isPlayerGesturesSupported(window, document)) {
    return
  }

  const root = window as Window & typeof globalThis & { __noutubePlayerGesturesInit?: boolean }
  if (root.__noutubePlayerGesturesInit) {
    return
  }
  root.__noutubePlayerGesturesInit = true

  attachPlayerGestureListeners(document, window)
}
