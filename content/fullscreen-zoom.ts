// Pinch-to-zoom for the fullscreen player. The WebView's own page zoom does not
// apply to the fullscreen element, so scale the <video> itself: YouTube's
// controls and captions are siblings of it and stay put.

import { isPlayerGesturesSupported } from './player-gestures'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Zoom {
  scale: number
  // Offset of the video's top-left corner from where YouTube laid it out.
  x: number
  y: number
}

interface Point {
  x: number
  y: number
}

const styleId = '_nou_fs_zoom'
const zoomedAttribute = 'data-_nou_fs_zoom'

const MAX_SCALE = 5
// Releasing a pinch this close to the fitted or the filled size lands on it.
const SNAP_RATIO = 1.1
const PAN_THRESHOLD_PX = 10
const SNAP_TRANSITION = 'transform 0.15s ease-out'

const IDENTITY: Zoom = { scale: 1, x: 0, y: 0 }

const BLOCKING_SELECTOR = '#_nou_fs_panel, #_nou_lock_overlay'

const IGNORED_TARGET_SELECTOR = [
  'input',
  '[role="slider"]',
  '.ytPlayerProgressBarHost',
  '.ytChapteredProgressBarHost',
  '.ytp-progress-bar',
  '.ytm-progress-bar',
  '.progress-bar',
  'ytm-engagement-panel-section-list-renderer',
  'ytm-bottom-sheet-renderer',
  'bottom-sheet-container',
  'ytm-confirm-dialog-renderer',
  '[role="dialog"]',
].join(', ')

/** The scale at which the video covers the whole viewport. */
export function getFillScale(video: Box, viewport: Box) {
  return Math.max(viewport.width / video.width, viewport.height / video.height, 1)
}

function clampAxis(offset: number, start: number, size: number, viewStart: number, viewSize: number) {
  const slack = viewSize - size
  // Smaller than the viewport: keep it centred. Larger: never expose an edge.
  const position = slack >= 0 ? viewStart + slack / 2 : Math.min(Math.max(start + offset, viewStart + slack), viewStart)
  return position - start
}

export function clampZoom(zoom: Zoom, video: Box, viewport: Box): Zoom {
  const scale = Math.min(Math.max(zoom.scale, 1), Math.max(MAX_SCALE, getFillScale(video, viewport)))
  if (scale === 1) return IDENTITY
  return {
    scale,
    x: clampAxis(zoom.x, video.x, video.width * scale, viewport.x, viewport.width),
    y: clampAxis(zoom.y, video.y, video.height * scale, viewport.y, viewport.height),
  }
}

/** Rescales so that what was under `from` ends up under `to`. */
export function zoomAround(zoom: Zoom, scale: number, from: Point, to: Point, video: Box): Zoom {
  const ratio = scale / zoom.scale
  return {
    scale,
    x: to.x - video.x - (from.x - video.x - zoom.x) * ratio,
    y: to.y - video.y - (from.y - video.y - zoom.y) * ratio,
  }
}

export function getSnapScale(scale: number, fillScale: number) {
  // The two ranges overlap when the video nearly fills the screen already, so
  // the closer size wins; otherwise pinching in could never restore the video.
  const toFill = Math.max(scale / fillScale, fillScale / scale)
  if (Math.min(scale, toFill) >= SNAP_RATIO) return scale
  return scale <= toFill ? 1 : fillScale
}

const getFullscreenElement = () =>
  (document.fullscreenElement || (document as any).webkitFullscreenElement) as HTMLElement | null

const getMidpoint = (touches: TouchList): Point => ({
  x: (touches[0].clientX + touches[1].clientX) / 2,
  y: (touches[0].clientY + touches[1].clientY) / 2,
})

const getDistance = (touches: TouchList) =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)

function createTouchCancel(touch: Touch): Event {
  try {
    return new TouchEvent('touchcancel', { bubbles: true, changedTouches: [touch] })
  } catch {
    // Some WebKit versions expose TouchEvent without a usable constructor.
    return Object.assign(new Event('touchcancel', { bubbles: true }), {
      touches: [],
      targetTouches: [],
      changedTouches: [touch],
    })
  }
}

export function attachFullscreenZoom() {
  let video: HTMLVideoElement | null = null
  let zoom = IDENTITY
  // Stay on "filled" across relayouts, where the scale itself changes.
  let filled = false
  // idle: watching. pinch/pan: ours. done: ours until every finger is lifted.
  let mode: 'idle' | 'pinch' | 'pan' | 'done' = 'idle'
  let touching = false
  let firstTarget: EventTarget | null = null
  let ignored = false
  let pannable = false
  let start = { zoom, point: { x: 0, y: 0 }, distance: 0 }

  const getBoxes = () => {
    const player = video?.closest<HTMLElement>('#movie_player')
    if (!video || !player || !video.offsetWidth || !video.offsetHeight) return null
    const viewport = player.getBoundingClientRect()
    const parent = (video.offsetParent || player).getBoundingClientRect()
    return {
      viewport,
      // offset* ignores transforms, so this is the box YouTube laid out.
      video: {
        x: parent.x + video.offsetLeft,
        y: parent.y + video.offsetTop,
        width: video.offsetWidth,
        height: video.offsetHeight,
      },
    }
  }

  // A stylesheet, because YouTube keeps clearing the inline transform. Updated
  // through the CSSOM: rewriting its text on every move would wake each
  // document-wide childList observer we have.
  const render = (transition = 'none') => {
    let style = document.getElementById(styleId) as HTMLStyleElement | null
    if (!video) {
      style?.remove()
      return
    }
    // Only this element: a replacement must not inherit the transform.
    video.setAttribute(zoomedAttribute, '')
    if (!style) {
      style = document.createElement('style')
      style.id = styleId
      style.textContent = `#movie_player video[${zoomedAttribute}] { transform-origin: 0 0 !important; }`
      document.head.append(style)
    }
    const rule = style.sheet?.cssRules[0] as CSSStyleRule | undefined
    rule?.style.setProperty('transition', transition, 'important')
    rule?.style.setProperty('transform', `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`, 'important')
  }

  const relayout = () => {
    const boxes = getBoxes()
    if (!boxes || (zoom.scale === 1 && !filled)) return
    const { video: box, viewport } = boxes
    if (filled) {
      const scale = getFillScale(box, viewport)
      const x = viewport.x + (viewport.width - box.width * scale) / 2 - box.x
      const y = viewport.y + (viewport.height - box.height * scale) / 2 - box.y
      zoom = clampZoom({ scale, x, y }, box, viewport)
    } else {
      zoom = clampZoom(zoom, box, viewport)
    }
    render()
  }
  const resizeObserver = new ResizeObserver(relayout)

  const reset = () => {
    touching = false
    zoom = IDENTITY
    filled = false
    mode = 'idle'
    resizeObserver.disconnect()
    video?.removeAttribute(zoomedAttribute)
    video = null
    render()
  }

  // YouTube replaces the element now and then; a zoom belongs to the old one.
  const bindVideo = () => {
    const current = getFullscreenElement()?.querySelector<HTMLVideoElement>('#movie_player video') ?? null
    if (current === video) return
    reset()
    video = current
    if (video) {
      resizeObserver.observe(video)
      const player = video.closest('#movie_player')
      if (player) resizeObserver.observe(player)
    }
  }

  const swallow = (event: Event) => {
    event.stopImmediatePropagation()
    if (event.cancelable) event.preventDefault()
  }

  // YouTube has already seen the first finger go down. Cancel it there, or it
  // would go on to treat the gesture as a tap, a swipe or a long press.
  const takeOver = (event: TouchEvent) => {
    firstTarget?.dispatchEvent(createTouchCancel(event.touches[0]))
  }

  const startPinch = (touches: TouchList) => {
    mode = 'pinch'
    start = { zoom, point: getMidpoint(touches), distance: Math.max(getDistance(touches), 1) }
  }

  const onTouchStart = (event: TouchEvent) => {
    // Fingers landing together are reported at once, without a first event that
    // has a single touch.
    const fresh = !touching || event.touches.length === 1
    if (fresh) {
      mode = 'idle'
      bindVideo()
      // After bindVideo, which resets this for a new video.
      touching = true
      firstTarget = event.target
      const target = event.target instanceof Element ? event.target : null
      ignored =
        !video || !target || Boolean(target.closest(IGNORED_TARGET_SELECTOR) || document.querySelector(BLOCKING_SELECTOR))
      const { clientX: x, clientY: y } = event.touches[0]
      start = { zoom, point: { x, y }, distance: 0 }
      // At the filled size a drag is still YouTube's swipe out of fullscreen;
      // only a closer zoom leaves enough hidden to be worth panning. Decided up
      // front, as YouTube shrinks the player while that swipe is under way.
      const boxes = getBoxes()
      pannable = Boolean(boxes && zoom.scale > getFillScale(boxes.video, boxes.viewport) * 1.01)
    }
    if (ignored || event.touches.length === 1) return
    if (event.touches.length === 2) {
      if (mode === 'idle' && !fresh) takeOver(event)
      startPinch(event.touches)
    }
    swallow(event)
  }

  const onTouchMove = (event: TouchEvent) => {
    if (ignored) return
    const boxes = getBoxes()
    if (!boxes) return

    if (mode === 'idle' && event.touches.length === 1) {
      if (!pannable) return
      const { clientX, clientY } = event.touches[0]
      if (Math.hypot(clientX - start.point.x, clientY - start.point.y) >= PAN_THRESHOLD_PX) {
        takeOver(event)
        mode = 'pan'
      }
    }

    if (mode === 'pinch' && event.touches.length >= 2) {
      // Clamp the scale before placing, so pushing past a limit doesn't drift.
      const { scale } = clampZoom(
        { ...start.zoom, scale: (start.zoom.scale * getDistance(event.touches)) / start.distance },
        boxes.video,
        boxes.viewport,
      )
      const next = zoomAround(start.zoom, scale, start.point, getMidpoint(event.touches), boxes.video)
      zoom = clampZoom(next, boxes.video, boxes.viewport)
      filled = false
      render()
    } else if (mode === 'pan') {
      const { clientX: x, clientY: y } = event.touches[0]
      const next = zoomAround(start.zoom, start.zoom.scale, start.point, { x, y }, boxes.video)
      zoom = clampZoom(next, boxes.video, boxes.viewport)
      render()
    }
    if (mode === 'idle') {
      // Undecided: keep YouTube from starting on what may become a pan, but
      // leave the default alone, as preventing it would cost a shaky tap its click.
      event.stopImmediatePropagation()
      return
    }
    swallow(event)
  }

  const onTouchEnd = (event: TouchEvent) => {
    // Our own synthetic touchcancel comes through here as well.
    if (!event.isTrusted) return
    if (event.touches.length === 0) touching = false
    if (ignored || mode === 'idle') return
    if (mode === 'pinch' && event.touches.length >= 2) {
      // One of three fingers lifted, maybe one of the two being measured.
      startPinch(event.touches)
    } else if (mode === 'pinch') {
      mode = 'done'
      const boxes = getBoxes()
      if (boxes) {
        const fillScale = getFillScale(boxes.video, boxes.viewport)
        const scale = getSnapScale(zoom.scale, fillScale)
        const center = {
          x: boxes.viewport.x + boxes.viewport.width / 2,
          y: boxes.viewport.y + boxes.viewport.height / 2,
        }
        const snapped = scale !== zoom.scale
        zoom = clampZoom(zoomAround(zoom, scale, center, center, boxes.video), boxes.video, boxes.viewport)
        filled = scale === fillScale && scale > 1
        render(snapped ? SNAP_TRANSITION : undefined)
      }
    }
    swallow(event)
    if (event.touches.length === 0) mode = 'idle'
  }

  const options = { capture: true, passive: false }
  let active = false

  // The listeners are non-passive, which costs scrolling performance, so they
  // only exist while there is a fullscreen player. On window, to run ahead of
  // every document-level handler.
  const onFullscreenChange = () => {
    const next = Boolean(getFullscreenElement())
    if (!next) reset()
    if (next === active) return
    active = next
    const method = active ? 'addEventListener' : 'removeEventListener'
    window[method]('touchstart', onTouchStart as EventListener, options)
    window[method]('touchmove', onTouchMove as EventListener, options)
    window[method]('touchend', onTouchEnd as EventListener, options)
    window[method]('touchcancel', onTouchEnd as EventListener, options)
  }

  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange)
}

export function installFullscreenZoom() {
  if (!isPlayerGesturesSupported(window, document)) return

  const root = window as Window & typeof globalThis & { __noutubeFullscreenZoomInit?: boolean }
  if (root.__noutubeFullscreenZoomInit) return
  root.__noutubeFullscreenZoomInit = true

  attachFullscreenZoom()
}
