import { intercept } from './intercept'
import { installNoAdWatchLinks } from './no-ad-request'
import { installH264ify } from './h264ify'
import { installClickbaitThumbnails } from './clickbait'
import { injectCSS } from './css'
import { initNouTube } from './noutube'
import { handleMutations, handleVideoPlayer } from './player'
import { emit, whenRootReady } from './utils'
import { handleDialogs } from './dialogs'
import { handleMenu } from './menu'
import { pinchToZoom } from './pinch'
import { installBlocklistFilter } from './blocklist'
import { installDislikeCount } from './dislikes'
import { installCommentTranslateButtons } from './translate'
import { interceptClipboard } from './clipboard'
import { installWatchNavigation } from './watch-nav'
import { installFullscreenControls } from './fullscreen-controls'
import { installFullscreenZoom } from './fullscreen-zoom'
import { installIOSFullscreen } from './ios-fullscreen'
import { installSystemCaptionStyle } from './captions'
import { installEncodedAuthorNameFix } from './author-names'
import { guardMediaSessionHandlers, installBackgroundGuard } from './background-guard'
import { installIOSMediaSession } from './ios-media-session'
import { installSplitView, navigateWatch, setMuted, setNativeMini } from './split-view'
import { installPlayerGestures } from './player-gestures'
import { installSortMenu } from './sort-menu'

try {
  if ((window as any).NouTubePreferH264) {
    installH264ify()
  }

  const clickbaitTarget = (window as any).NouTubeClickbaitThumbnail
  if (clickbaitTarget && clickbaitTarget !== 'default') {
    installClickbaitThumbnails(clickbaitTarget)
  }

  // Before anything of YouTube's runs: it registers the Media Session handlers
  // that carry a headphone or lock screen press while its early scripts run,
  // and the guard has to have wrapped them by then.
  if (window.isAndroid) {
    guardMediaSessionHandlers()
  }

  window.NouTube = initNouTube()
  installIOSMediaSession()
  installIOSFullscreen()
  if ((window as any).NouTubeNoAdRequests) installNoAdWatchLinks(navigateWatch)
  ;(window.NouTube as any).setMuted = setMuted
  ;(window.NouTube as any).setNativeMini = setNativeMini
  ;(window.NouTube as any).navigateWatch = navigateWatch
  interceptClipboard()
  installWatchNavigation()
  installSplitView()

  if (!window.electron) {
    intercept()
  }

  whenRootReady(() => {
    injectCSS()
    installSystemCaptionStyle()
    emit('onload')
    initObserver()
  })

  // YouTube pauses playback with a "Continue watching?" prompt once _lact goes
  // stale for hours. Refreshing it every minute keeps the session active for
  // the whole background playback, not just the first prompt interval.
  setInterval(() => (window._lact = Date.now()), 60 * 1000)
} catch (e) {
  console.error('NouScript: ', e)
}

async function initObserver() {
  const player = document.querySelector('#movie_player')
  if (player) {
    handleVideoPlayer(player)
  }
  const observer = new MutationObserver((mutations) => {
    // YouTube swaps #movie_player out on its own, so watching only until the
    // first one is found would leave progress unrecorded for the rest of the
    // session. handleVideoPlayer ignores an element it has already bound.
    handleMutations(mutations)
    handleDialogs()
  })
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  })

  handleMenu()
  installSortMenu()
  installBlocklistFilter()
  installDislikeCount()
  installDoubleTapGestures()
  installPlayerGestures()
  installFullscreenControls()
  installFullscreenZoom()
  installCommentTranslateButtons()
  installEncodedAuthorNameFix()
  if (window.isAndroid) {
    installBackgroundGuard()
  }

  // The viewport tag it rewrites is in a <head> that is not parsed yet when
  // this runs at document start.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', pinchToZoom, { once: true })
  } else {
    pinchToZoom()
  }
}

function installDoubleTapGestures() {
  if (!window.isAndroid) {
    return
  }

  const root = window as Window & typeof globalThis & { __noutubeDoubleTapGesturesInit?: boolean }
  if (root.__noutubeDoubleTapGesturesInit) {
    return
  }
  root.__noutubeDoubleTapGesturesInit = true

  let lastTapAt = 0
  let lastTapX = 0
  let lastTapY = 0
  let multiTouchSequence = false

  // YouTube uses double-tap inside the player to seek ±10s, so never steal it there.
  const isIgnored = (target: Element) =>
    Boolean(
      target.closest(
        'input, textarea, select, button, a, video, audio, [contenteditable="true"], [role="button"],' +
          '#movie_player, .html5-video-player, #player, #player-container-id, ytm-player, ytd-player, #shorts-player',
      ),
    )

  const isFullscreen = () =>
    Boolean(document.fullscreenElement || (document as any).webkitFullscreenElement)

  document.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length > 1) multiTouchSequence = true
    },
    { passive: true, capture: true },
  )

  document.addEventListener(
    'touchend',
    (event) => {
      if (multiTouchSequence) {
        if (event.touches.length === 0) multiTouchSequence = false
        return
      }
      if (event.changedTouches.length !== 1) return
      // In fullscreen the toolbar is hidden anyway and the player owns double-tap seeking.
      if (isFullscreen()) {
        lastTapAt = 0
        return
      }
      const touch = event.changedTouches[0]
      const now = Date.now()
      const dx = touch.clientX - lastTapX
      const dy = touch.clientY - lastTapY
      const isDoubleTap = now - lastTapAt <= 300 && dx * dx + dy * dy <= 48 * 48

      lastTapAt = now
      lastTapX = touch.clientX
      lastTapY = touch.clientY

      if (!isDoubleTap) return
      lastTapAt = 0

      const eventTarget = event.target instanceof Element ? event.target : null
      const target = eventTarget || document.elementFromPoint(touch.clientX, touch.clientY)
      if (!target || isIgnored(target)) return
      const settings = window.NouTube?.getSettings?.()
      if (settings?.doubleTapToToggleHeader) {
        event.preventDefault()
        emit('header-double-tap')
      }
    },
    { passive: false, capture: true },
  )
}
