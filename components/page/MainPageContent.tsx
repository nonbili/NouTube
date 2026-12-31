import { useCallback, useEffect, useRef, useState } from 'react'
import { useValue, useObserveEffect } from '@legendapp/state/react'
import { ui$, updateUrl } from '@/states/ui'
import { tabs$, type Tab } from '@/states/tabs'
import { queue$ } from '@/states/queue'
import { settings$ } from '@/states/settings'
import { watchLoadUrl } from '@/lib/watch-load-url'
import { bookmarks$, newBookmark } from '@/states/bookmarks'
import { createLogger } from '@/lib/log'
import { EmbedVideoModal } from '@/components/modal/EmbedVideoModal'
import NouTubeViewModule, { NouTubeView } from '@/modules/nou-tube-view'
import { AppState, StyleSheet, View } from 'react-native'
import { setPageUrl } from '@/lib/page'
import { advanceQueue, trackQueuePlaying, getQueueLaunchUrl } from '@/lib/queue'
import { getLastPlaying } from '@/lib/last-playing'
import { normalizeUrl } from '@/lib/url'
import { showToast } from '@/lib/toast'
import { clsx, isAndroid, isIos, isWeb, nIf } from '@/lib/utils'
import type { WebviewTag } from 'electron'
import { NouHeader } from '../header/NouHeader'
import { WebviewContainer } from './webview-container'
import { PageLoadError } from './PageLoadError'
import { syncSupabase } from '@/lib/supabase/sync'
import { useAccountChoicePrompt } from '@/lib/hooks/useAccountChoicePrompt'
import { auth$ } from '@/states/auth'
import { useMe } from '@/lib/hooks/useMe'
import { ObservableHint } from '@legendapp/state'
import { mainClient } from '@/lib/main-client'
import { taskbarControls } from '@/lib/taskbar-controls'
import { onDownloadProgress } from '@/lib/download-progress'
import { describeDownloadError } from '@/lib/download-error'
import { t } from 'i18next'
import { useTranslation } from 'react-i18next'
import { menuLabelsScript } from '@/lib/menu-labels'
import { downloads$ } from '@/states/downloads'
import { resolveUserAgent } from '@/lib/useragent'
import { retryNativeViewCall } from '@/lib/native-view-call'
import { openPastedUrl } from '@/lib/paste-url'
import { usePasteUrl } from '@/lib/hooks/usePasteUrl'
import { useWebviewFocusReturn } from '@/lib/hooks/useWebviewFocusReturn'
import { history$ } from '@/states/history'
import { buildUserScriptSources, userScriptsInvalidationSource } from '@/lib/user-styles'
import { getUserStylesSnapshot, userStyles$ } from '@/states/user-styles'
import { blocklist$, getBlocklistSnapshot } from '@/states/blocklist'
import { addSystemCaptionStyleListener, getSystemCaptionStyle } from '@/lib/system-captions'
import { addSystemDesktopModeListener, getSystemDesktopMode } from '@/lib/desktop-mode'
import { addPictureInPictureListener } from '@/lib/picture-in-picture'
import { useDesktopMode } from '@/lib/hooks/useDesktopMode'
import { SettingsModal } from '../modal/SettingsModal'
import { PlayerFrame } from './PlayerFrame'
import { GoogleLoginNotice } from './GoogleLoginNotice'
import {
  closePlayer,
  isSplitWatchEnabled,
  isWatchUrl,
  openInPlayer,
  openInBrowse,
  reapplyPlayerMode,
  setBrowseWebview,
  setPlayerWebview,
  setSplitPageUrl,
  syncBrowseMute,
  syncForegroundWebview,
  warmPlayerWebview,
} from '@/lib/split-view'

let restored = false
const logger = createLogger('sync')
// Coming back to the app syncs at most this often.
const RETURN_SYNC_THROTTLE_MS = 30 * 1000

const onScroll = ({
  dy,
  y,
  autoHideHeader,
  hideToolbarWhenScrolled,
}: {
  dy?: number
  y?: number
  autoHideHeader: boolean
  hideToolbarWhenScrolled: boolean
}) => {
  if (hideToolbarWhenScrolled && typeof y === 'number') {
    ui$.headerShown.set(y <= 0)
    return
  }

  if (!autoHideHeader || typeof dy !== 'number') {
    return
  }

  const headerHeight = ui$.headerHeight.get()
  const headerShown = ui$.headerShown.get()
  if (Math.abs(dy) <= headerHeight / 2) {
    return
  }
  if (dy < 0 && headerShown) {
    ui$.headerShown.set(false)
  } else if (dy > 0 && !headerShown) {
    ui$.headerShown.set(true)
  }
}

function restoreLastPlaying(webview: any) {
  if (webview && settings$.restoreOnStart.get() && !restored) {
    restored = true
    webview.executeJavaScript('window.NouTube.restoreLastPlaying()')
  }
}

const YOUTUBE_HOSTS = ['m.youtube.com', 'music.youtube.com', 'www.youtube.com', 'youtube.com', 'youtu.be']

const executeQuietly = (webview: WebviewTag | null, script: string) => {
  try {
    void webview?.executeJavaScript(script).catch?.(() => undefined)
  } catch {}
}

// WebKit throws on localStorage while the webview is still on about:blank,
// which must not keep the settings from reaching a page that is already up.
const settingsSyncScript = (value: string) =>
  `try { localStorage.setItem('nou:settings', '${value}') } catch {} window.NouTube?.setSettings?.(${value})`

/* Keeps a background tab's video paused until the tab is first shown, so
 * restoring several watch pages at startup does not play them all at once.
 * Media events do not bubble, hence the capture listener on the document. */
const holdPlaybackSource = `(() => {
  window._nou_holdPlayback = true
  const pause = (video) => { try { video.pause() } catch {} }
  if (!window._nou_holdPlaybackInstalled) {
    window._nou_holdPlaybackInstalled = true
    document.addEventListener('play', (e) => {
      if (window._nou_holdPlayback && e.target instanceof HTMLMediaElement) pause(e.target)
    }, true)
  }
  document.querySelectorAll('video, audio').forEach((video) => { if (!video.paused) pause(video) })
})()`
const releasePlaybackSource = 'window._nou_holdPlayback = false'

/* Tells the page which half of the split watch view it is, so it can hand over
 * the links the other half owns (see content/split-view.ts). */
const splitRolePrelude = (enabled: boolean, role: 'browse' | 'player', mini = false) =>
  enabled ? `window.NouTubeRole = ${JSON.stringify(role)};window.NouTubeNativeMini = ${mini};` : ''

const getContentSettingsSnapshot = () => {
  const {
    sponsorBlock,
    blockAds,
    playbackRate,
    playbackQuality,
    loopVideo,
    disableAutoplay,
    miniPlayer,
    pictureInPicture,
    showDislikes,
    showOriginalVideoTitle,
    doubleTapToToggleHeader,
    translateComments,
    translationTargetLanguage,
    replaceWatchNavigation,
    useSystemCaptionStyle,
    showMediaNotificationPrevButton,
    showMediaNotificationNextButton,
    showMediaNotificationRewindButton,
    showMediaNotificationForwardButton,
  } = settings$.get()
  return {
    sponsorBlock,
    blockAds,
    playbackRate,
    playbackQuality,
    loopVideo,
    disableAutoplay,
    miniPlayer,
    pictureInPicture,
    showDislikes,
    showOriginalVideoTitle,
    doubleTapToToggleHeader,
    translateComments: !isWeb && translateComments && Boolean(translationTargetLanguage),
    replaceWatchNavigation,
    captionStyle: useSystemCaptionStyle ? getSystemCaptionStyle() : null,
    // iOS takes the lock screen buttons from the page (content/ios-media-session.ts).
    showMediaNotificationPrevButton,
    showMediaNotificationNextButton,
    showMediaNotificationRewindButton,
    showMediaNotificationForwardButton,
  }
}

const DesktopTabView: React.FC<{
  tab: Tab
  index: number
  isActive: boolean
  contentJs: string
  userAgent: string
  onMessage: (type: string, data: any) => void
  buildPrelude: () => string
}> = ({ tab, index, isActive, contentJs, userAgent, onMessage, buildPrelude }) => {
  const webviewRef = useRef<WebviewTag>(null)
  const readyRef = useRef(false)
  const initialUrlRef = useRef(tab.pageUrl || tab.url)
  const lastRequestedUrlRef = useRef(tab.url)
  // Set for a tab mounted in the background (every inactive tab on restore)
  // and cleared the first time it is shown; a tab switched away from keeps
  // playing as before.
  const holdPlaybackRef = useRef(!isActive)
  const hideShorts = useValue(settings$.hideShorts)
  const preferH264 = useValue(settings$.preferH264)
  const clickbaitThumbnail = useValue(settings$.clickbaitThumbnail)

  const reloadForUserAgent = useCallback(() => {
    const webview = webviewRef.current
    if (!webview || !readyRef.current || !isActive || webview.getUserAgent() === userAgent) return

    void webview.loadURL(webview.getURL(), { userAgent }).catch(() => undefined)
  }, [isActive, userAgent])

  const syncUserStylesToWebview = useCallback(() => {
    if (!readyRef.current) return
    const snapshot = getUserStylesSnapshot()
    const value = JSON.stringify(snapshot)
    executeQuietly(webviewRef.current, `window.NouTube?.setUserStyles?.(${value})`)
    // Scripts enabled since the page loaded still need their first run; the
    // invalidation stands down anything still pending from the previous set,
    // and the in-page guard keeps what already ran from running twice.
    executeQuietly(webviewRef.current, userScriptsInvalidationSource)
    for (const source of buildUserScriptSources(snapshot)) {
      executeQuietly(webviewRef.current, source)
    }
  }, [])

  const syncBlocklistToWebview = useCallback(() => {
    if (!readyRef.current) return
    const snapshot = getBlocklistSnapshot()
    const value = JSON.stringify(snapshot)
    executeQuietly(webviewRef.current, `window.NouTube?.setBlocklist?.(${value})`)
    void mainClient.setBlocklist(snapshot)
  }, [])

  const syncSettingsToWebview = useCallback(() => {
    if (!readyRef.current) return
    const settings = getContentSettingsSnapshot()
    const value = JSON.stringify(settings)
    executeQuietly(webviewRef.current, settingsSyncScript(value))
  }, [])

  const { i18n } = useTranslation()
  useEffect(() => {
    if (readyRef.current) executeQuietly(webviewRef.current, menuLabelsScript())
  }, [i18n.language])

  const toggleShorts = useCallback((hide?: boolean) => {
    if (!readyRef.current) return
    executeQuietly(webviewRef.current, hide ? 'window.NouTube?.hideShorts?.()' : 'window.NouTube?.showShorts?.()')
  }, [])

  const refreshCanGoBack = useCallback(() => {
    const webview = webviewRef.current
    if (!webview) return
    try {
      const canGoBack = webview.canGoBack()
      tabs$.setTabCanGoBack(Boolean(canGoBack), index)
    } catch {}
  }, [index])

  useEffect(() => {
    taskbarControls.registerTabWebview(tab.id, webviewRef.current)
    taskbarControls.setTabUrl(tab.id, initialUrlRef.current)
    return () => {
      taskbarControls.removeTab(tab.id)
    }
  }, [tab.id])

  useEffect(() => {
    if (!isActive || !webviewRef.current) {
      return
    }
    if (holdPlaybackRef.current) {
      holdPlaybackRef.current = false
      if (readyRef.current) {
        executeQuietly(webviewRef.current, releasePlaybackSource)
      }
    }
    ui$.webview.set(ObservableHint.opaque(webviewRef.current))
    ui$.pageUrl.set(tab.pageUrl || tab.url)
    refreshCanGoBack()
  }, [isActive, refreshCanGoBack, tab.pageUrl, tab.url])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || !tab.url) {
      return
    }
    if (lastRequestedUrlRef.current === tab.url) {
      return
    }
    lastRequestedUrlRef.current = tab.url
    try {
      if (webview.getURL() === tab.url) {
        return
      }
    } catch {}
    if (readyRef.current) {
      void webview.loadURL(tab.url, { userAgent }).catch(() => undefined)
    } else {
      webview.src = tab.url
    }
  }, [tab.url, userAgent])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview) {
      return
    }

    const onDomReady = () => {
      readyRef.current = true
      if (isActive) {
        ui$.webview.set(ObservableHint.opaque(webview))
      }
      if (holdPlaybackRef.current) {
        executeQuietly(webview, holdPlaybackSource)
      }
      // Bridged on the webview we just injected into, so background tabs get
      // the paste listener too.
      executeQuietly(
        webview,
        `window.isAndroid = false;\n${buildPrelude()}\n${contentJs}\n;window.NouTube?.bridgePaste?.()`,
      )
      // One call per script: a malformed script must not take the others, or
      // the content bundle above, down with it.
      for (const source of buildUserScriptSources(getUserStylesSnapshot())) {
        executeQuietly(webview, source)
      }
      toggleShorts(hideShorts)
      syncUserStylesToWebview()
      syncBlocklistToWebview()
      syncSettingsToWebview()
      refreshCanGoBack()
      reloadForUserAgent()
    }
    const onStartLoading = () => tabs$.setTabLoading(true, index)
    const onStopLoading = () => tabs$.setTabLoading(false, index)
    const onNavigate = (e: { url: string }) => {
      try {
        const { host } = new URL(e.url)
        void mainClient.toggleInterception(YOUTUBE_HOSTS.includes(host))
        tabs$.setTabPageUrl(e.url, index)
        if (isActive) {
          ui$.pageUrl.set(e.url)
        }
      } catch {
        tabs$.setTabPageUrl(e.url, index)
      }
      refreshCanGoBack()
    }
    const onDidNavigate = (e: { url: string }) => {
      onNavigate(e)
      taskbarControls.setTabUrl(tab.id, e.url, { resetPlayback: true })
    }
    const onDidNavigateInPage = (e: { url: string }) => {
      onNavigate(e)
      taskbarControls.setTabUrl(tab.id, e.url)
    }
    const onIpcMessage = (e: { channel: string; args: any[] }) => {
      // Play and pause flush this right away, so it is enough to track the
      // state; the webview's media-paused also fires for feed previews.
      if (e.channel === 'playback') {
        taskbarControls.reportTabPlayback(tab.id, Boolean(e.args[0]?.playing), Boolean(e.args[0]?.videoId))
      }
      // Tabs play independently, so the Discord presence has to know which one this came from.
      onMessage(e.channel, e.channel === 'playback' ? { ...e.args[0], source: tab.id } : e.args[0])
    }
    const onFavicon = (e: { favicons: string[] }) => {
      tabs$.setTabMeta({ title: webview.getTitle(), icon: e.favicons.at(-1) }, index)
    }
    const onTitle = (e: { title: string }) => {
      tabs$.setTabMeta({ title: e.title || webview.getTitle() }, index)
    }

    webview.addEventListener('dom-ready', onDomReady)
    webview.addEventListener('did-start-loading', onStartLoading)
    webview.addEventListener('did-stop-loading', onStopLoading)
    webview.addEventListener('did-finish-load', onStopLoading)
    webview.addEventListener('did-fail-load', onStopLoading)
    webview.addEventListener('did-fail-provisional-load', onStopLoading)
    webview.addEventListener('did-navigate', onDidNavigate)
    webview.addEventListener('did-navigate-in-page', onDidNavigateInPage)
    webview.addEventListener('ipc-message', onIpcMessage)
    webview.addEventListener('page-favicon-updated', onFavicon)
    webview.addEventListener('page-title-updated', onTitle)

    return () => {
      webview.removeEventListener('dom-ready', onDomReady)
      webview.removeEventListener('did-start-loading', onStartLoading)
      webview.removeEventListener('did-stop-loading', onStopLoading)
      webview.removeEventListener('did-finish-load', onStopLoading)
      webview.removeEventListener('did-fail-load', onStopLoading)
      webview.removeEventListener('did-fail-provisional-load', onStopLoading)
      webview.removeEventListener('did-navigate', onDidNavigate)
      webview.removeEventListener('did-navigate-in-page', onDidNavigateInPage)
      webview.removeEventListener('ipc-message', onIpcMessage)
      webview.removeEventListener('page-favicon-updated', onFavicon)
      webview.removeEventListener('page-title-updated', onTitle)
    }
  }, [
    buildPrelude,
    contentJs,
    hideShorts,
    index,
    isActive,
    onMessage,
    refreshCanGoBack,
    reloadForUserAgent,
    syncBlocklistToWebview,
    syncSettingsToWebview,
    syncUserStylesToWebview,
    tab.id,
    toggleShorts,
  ])

  useEffect(() => {
    reloadForUserAgent()
  }, [reloadForUserAgent])

  useObserveEffect(settings$.hideShorts, ({ value }) => toggleShorts(value))
  useObserveEffect(settings$.sponsorBlock, () => syncSettingsToWebview())
  useObserveEffect(settings$.blockAds, () => syncSettingsToWebview())
  useObserveEffect(settings$.playbackRate, () => syncSettingsToWebview())
  useObserveEffect(settings$.playbackQuality, () => syncSettingsToWebview())
  useObserveEffect(settings$.loopVideo, () => syncSettingsToWebview())
  useObserveEffect(settings$.disableAutoplay, () => syncSettingsToWebview())
  useObserveEffect(settings$.miniPlayer, () => syncSettingsToWebview())
  useObserveEffect(settings$.pictureInPicture, () => syncSettingsToWebview())
  useObserveEffect(settings$.showDislikes, () => syncSettingsToWebview())
  useObserveEffect(settings$.showOriginalVideoTitle, () => syncSettingsToWebview())
  useObserveEffect(settings$.doubleTapToToggleHeader, () => syncSettingsToWebview())
  useObserveEffect(userStyles$, () => syncUserStylesToWebview())
  useObserveEffect(blocklist$, () => syncBlocklistToWebview())
  useEffect(() => {
    if (!readyRef.current) return
    executeQuietly(
      webviewRef.current,
      `window.NouTubePreferH264 = ${preferH264 ? 'true' : 'false'}; window.NouTubeClickbaitThumbnail = ${JSON.stringify(clickbaitThumbnail)}; document.location.reload()`,
    )
  }, [clickbaitThumbnail, preferH264])

  return (
    <View
      pointerEvents={isActive ? 'auto' : 'none'}
      style={[StyleSheet.absoluteFill, { opacity: isActive ? 1 : 0, zIndex: isActive ? 1 : 0 }]}
    >
      <GoogleLoginNotice url={tab.pageUrl || tab.url} />
      <NouTubeView
        ref={webviewRef}
        style={{ flex: 1 }}
        src={initialUrlRef.current}
        useragent={userAgent}
        partition="persist:webview"
        allowpopups="true"
      />
    </View>
  )
}

export const MainPageContent: React.FC<{ contentJs: string }> = ({ contentJs }) => {
  const pageUrl = useValue(ui$.pageUrl)
  const embedVideoId = useValue(ui$.embedVideoId)
  usePasteUrl()
  useWebviewFocusReturn()
  const tabs = useValue(tabs$.tabs)
  const activeTabIndex = useValue(tabs$.activeTabIndex)
  const activeTabId = tabs[activeTabIndex]?.id
  const activePageUrl = useValue(tabs$.activePageUrl)
  useEffect(() => {
    if (isWeb) {
      taskbarControls.setActiveTab(activeTabId)
    }
  }, [activeTabId])
  const currentPageUrl = isWeb ? activePageUrl : pageUrl
  const nativeRef = useRef<typeof NouTubeViewModule>(null)
  const playerRef = useRef<typeof NouTubeViewModule>(null)
  const splitWatchView = useValue(settings$.miniPlayer) && isAndroid
  const playerUrl = useValue(ui$.playerUrl)
  const playerMode = useValue(ui$.playerMode)
  const playerFull = playerMode === 'full'
  const playerMini = playerMode === 'mini'
  const [playerPlaying, setPlayerPlaying] = useState(false)
  const playerPageUrl = useValue(ui$.playerPageUrl)
  const browsePageUrl = useValue(ui$.browsePageUrl)
  const hideShorts = useValue(settings$.hideShorts)
  const isYTMusic = useValue(settings$.isYTMusic)
  const autoHideHeader = useValue(settings$.autoHideHeader)
  const hideToolbarWhenScrolled = useValue(settings$.hideToolbarWhenScrolled)
  const doubleTapToToggleHeader = useValue(settings$.doubleTapToToggleHeader)
  const translateComments = useValue(settings$.translateComments)
  const translationTargetLanguage = useValue(settings$.translationTargetLanguage)
  const headerPosition = useValue(settings$.headerPosition)
  const headerHeight = useValue(ui$.headerHeight)
  const headerShown = useValue(ui$.headerShown)
  const pictureInPicture = useValue(ui$.pictureInPicture)
  const pullToRefreshEnabled = useValue(settings$.pullToRefreshEnabled)
  const defaultZoom = useValue(settings$.defaultZoom)
  const customUserAgent = useValue(settings$.userAgent)
  // Seeded before the first render reads it, so a start on an external display
  // mounts the webview with the desktop user agent instead of loading the
  // mobile site and reloading right after.
  const seededSystemDesktopMode = useRef(false)
  if (!seededSystemDesktopMode.current) {
    seededSystemDesktopMode.current = true
    ui$.systemDesktopMode.set(getSystemDesktopMode())
  }
  const desktopMode = useDesktopMode(isYTMusic)
  const preferH264 = useValue(settings$.preferH264)
  const clickbaitThumbnail = useValue(settings$.clickbaitThumbnail)
  const blocklistState = useValue(blocklist$)
  const [blocklistSynced, setBlocklistSynced] = useState(!isWeb)
  // Set once the native view gives up retrying a failed navigation (#339).
  // Kept per webview: an error belongs to the page that raised it, and showing
  // the browsing one's over the player -- or the other way round -- would cover
  // a page that loaded perfectly well.
  type LoadError = { url: string; description?: string; canReload: boolean }
  const [loadErrors, setLoadErrors] = useState<{ browse: LoadError | null; player: LoadError | null }>({
    browse: null,
    player: null,
  })
  const setLoadError = useCallback(
    (view: 'browse' | 'player', error: LoadError | null) =>
      setLoadErrors((current) => (current[view] === error ? current : { ...current, [view]: error })),
    [],
  )
  const loadError = (splitWatchView && playerFull ? loadErrors.player : loadErrors.browse) ?? null
  const buildPrelude = () =>
    `window.NouTubeInitialSettings = ${JSON.stringify(getContentSettingsSnapshot())};` +
    `window.NouTubeHideShorts = ${settings$.hideShorts.get() ? 'true' : 'false'};` +
    `window.NouTubePreferH264 = ${settings$.preferH264.get() ? 'true' : 'false'};` +
    `window.NouTubeClickbaitThumbnail = ${JSON.stringify(settings$.clickbaitThumbnail.get())};` +
    `window.NouTubeUserStyles = ${JSON.stringify(getUserStylesSnapshot())};` +
    `window.NouTubeBlocklist = ${JSON.stringify(getBlocklistSnapshot())};` +
    `window.NouTubeDownloads = ${isIos ? 'false' : 'true'};` +
    menuLabelsScript()
  // Subscribed so the next document starts with the current preference: the
  // prelude decides what the in-page interceptor strips before the page renders,
  // and the post-load sync cannot bring back data stripped on the way in.
  const blockAds = useValue(settings$.blockAds)
  const contentSettings = { ...getContentSettingsSnapshot(), blockAds }
  // Subscribed so a saved or toggled script reaches the next document start.
  const userStylesState = useValue(userStyles$)
  const userScriptsOnStart = buildUserScriptSources(getUserStylesSnapshot(userStylesState))
  const preludeJs =
    `window.NouTubeNoAdRequests = ${isAndroid || isIos};` +
    `window.NouTubeInitialSettings = ${JSON.stringify(contentSettings)};` +
    `window.NouTubeHideShorts = ${hideShorts ? 'true' : 'false'};` +
    `window.NouTubePreferH264 = ${preferH264 ? 'true' : 'false'};` +
    `window.NouTubeClickbaitThumbnail = ${JSON.stringify(clickbaitThumbnail)};` +
    `window.NouTubeUserStyles = ${JSON.stringify(getUserStylesSnapshot())};` +
    `window.NouTubeBlocklist = ${JSON.stringify(getBlocklistSnapshot(blocklistState))};` +
    `window.NouTubeDownloads = ${isIos ? 'false' : 'true'};` +
    menuLabelsScript()
  const { userId, me } = useMe()
  useAccountChoicePrompt()
  const userAgent = resolveUserAgent(
    isIos ? 'ios' : isWeb ? 'web' : 'android',
    customUserAgent,
    desktopMode,
  )
  const getNoutube = useCallback(() => ui$.webview.get() || nativeRef.current, [])
  const nativeDoubleTapHeader = isAndroid && doubleTapToToggleHeader
  // Native has no vertical sidebar layout, so the toolbar overlays the page in
  // portrait and landscape alike.
  const nativeHeaderOverlays = !isWeb && (autoHideHeader || hideToolbarWhenScrolled || nativeDoubleTapHeader)
  const nativeHeaderInset = nativeHeaderOverlays && headerShown && !pictureInPicture ? headerHeight : 0

  useEffect(() => {
    if (isWeb) {
      // The main process filters the server-rendered ytInitialData, so it needs
      // the blocklist and the ad blocking preference before any webview starts
      // navigating.
      void Promise.all([
        mainClient.setBlocklist(getBlocklistSnapshot()),
        mainClient.setBlockAds(settings$.blockAds.peek()),
      ])
        .catch(() => undefined)
        .then(() => setBlocklistSynced(true))
    }

    // Background yt-dlp update every 2 weeks
    const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000
    const now = Date.now()
    const lastUpdate = settings$.lastYtDlpUpdate.get()
    if (now - lastUpdate > TWO_WEEKS) {
      mainClient.updateYtDlp().then(() => {
        settings$.lastYtDlpUpdate.set(now)
      })
    }

    return onDownloadProgress((payload) => {
      const current = downloads$[payload.url].get()
      if (!current) return

      if (payload.line) downloads$[payload.url].progressLine.set(payload.line)
      if (typeof payload.progress === 'number') downloads$[payload.url].progress.set(payload.progress)
      if (payload.done) {
        if (payload.error) {
          console.error('download error', payload)
          const { messageKey, detail } = describeDownloadError(payload.line || '', isIos)
          downloads$[payload.url].assign({
            phase: 'error',
            errorMsg: messageKey ? t(messageKey) : detail || t('modals.downloadFailed'),
          })
        } else {
          downloads$[payload.url].assign({
            progress: 100,
            savedPath: payload.filePath || '',
            phase: 'done',
          })
        }
      }
    })
  }, [])

  // Both native webviews are live at once in the split watch view, so every
  // setting has to reach the player as well as the browsing page.
  const nativeViews = useCallback(() => [nativeRef.current, playerRef.current].filter(Boolean) as any[], [])

  // The language is only applied after the first render, by which time a page
  // may already have started with the previous labels.
  const { i18n } = useTranslation()
  useEffect(() => {
    for (const ref of nativeViews()) {
      executeQuietly(ref, menuLabelsScript())
    }
  }, [i18n.language, nativeViews])

  const toggleShorts = useCallback(
    (hide?: boolean) => {
      for (const ref of nativeViews()) {
        executeQuietly(ref, hide ? 'window.NouTube?.hideShorts?.()' : 'window.NouTube?.showShorts?.()')
      }
    },
    [nativeViews],
  )

  const syncUserStylesToWebview = useCallback(() => {
    const snapshot = getUserStylesSnapshot()
    const value = JSON.stringify(snapshot)
    for (const ref of nativeViews()) {
      executeQuietly(ref, `window.NouTube?.setUserStyles?.(${value})`)
      executeQuietly(ref, userScriptsInvalidationSource)
      for (const source of buildUserScriptSources(snapshot)) {
        executeQuietly(ref, source)
      }
    }
  }, [nativeViews])

  const syncBlocklistToWebview = useCallback(() => {
    const snapshot = getBlocklistSnapshot()
    const value = JSON.stringify(snapshot)
    for (const ref of nativeViews()) {
      executeQuietly(ref, `window.NouTube?.setBlocklist?.(${value})`)
    }
    if (isWeb) {
      void mainClient.setBlocklist(snapshot)
    }
  }, [nativeViews])

  const syncSettingsToWebview = useCallback(() => {
    const settings = getContentSettingsSnapshot()
    const value = JSON.stringify(settings)
    for (const ref of nativeViews()) {
      executeQuietly(ref, settingsSyncScript(value))
    }
    if (isWeb) {
      // Electron strips ads in the main process rather than in the page (see
      // content/main.ts), so the preference has to reach it as well; it applies
      // from the next request on.
      void mainClient.setBlockAds(settings.blockAds)
    }
  }, [nativeViews])

  // The url observer below fires once as it mounts. When the restore above put
  // the video straight into the player, that first fire is the browsing page's
  // own url and would send it back to the front, hiding the restored video.
  const skipFirstUrlObserve = useRef(false)

  useEffect(() => {
    if (isWeb || ui$.url.get()) {
      return
    }
    // Start straight on the last playing video with its position in the url:
    // loading home first and letting the page restore itself loads twice, the
    // first time from 0. An unfinished queue takes precedence over the last
    // playing video when both settings are on.
    const queueUrl = settings$.openQueueOnLaunch.get() ? getQueueLaunchUrl() : undefined
    const startUrl = queueUrl ?? (settings$.restoreOnStart.get() ? getLastPlaying()?.url : undefined)
    const home = isYTMusic ? 'https://music.youtube.com' : 'https://m.youtube.com'
    if (startUrl) {
      restored = true
      const url = normalizeUrl(startUrl)
      // In the split view the restored video belongs to the player, and the
      // browsing webview still needs a page of its own to come back to. Only
      // youtube.com videos reach the player, and YouTube Music on the browsing
      // side would close it (see setSplitPageUrl), so that page is YouTube.
      if (isSplitWatchEnabled() && isWatchUrl(url)) {
        skipFirstUrlObserve.current = true
        ui$.url.set('https://m.youtube.com')
        openInPlayer(url)
        return
      }
      ui$.url.set(url)
      return
    }
    ui$.url.set(home)
  }, [])

  useEffect(() => {
    auth$.plan.set(me?.plan)
    let lastRunAt = 0
    const runSync = () => {
      lastRunAt = Date.now()
      void syncSupabase().catch((error) => {
        logger.error('syncSupabase failed', error)
      })
    }

    if (userId && me?.plan && me.plan !== 'free') {
      runSync()
      const timer = setInterval(
        () => runSync(),
        5 * 60 * 1000, // 5 minutes
      )
      // Coming back to the app is when another device's changes are most likely waiting.
      const appState = AppState.addEventListener('change', (state) => {
        if (state === 'active' && Date.now() - lastRunAt >= RETURN_SYNC_THROTTLE_MS) runSync()
      })
      return () => {
        clearInterval(timer)
        appState.remove()
      }
    }
  }, [me?.plan, userId])

  const onMessage = useCallback(
    async (type: string, data: any, source: 'browse' | 'player' = 'browse') => {
      // Preloading home is infrastructure, not playback: its previews and
      // redirects must not update history, advance the queue, or open a page.
      if (
        source === 'player' && !ui$.playerUrl.get() &&
        !['onload', 'play-state', '[content]', '[kotlin]', 'log'].includes(type)
      ) return
      // The hidden webview keeps running; its chrome events would fight the
      // page the user is actually looking at.
      const isForeground =
        !splitWatchView || source === (ui$.playerMode.get() === 'full' ? 'player' : 'browse')
      switch (type) {
        case '[content]':
        case '[kotlin]':
        case 'log':
          console.log(type, data)
          if (data.msg === 'YoutubeDL initialized successfully') {
            showToast(data.msg)
          } else if (typeof data.msg === 'string' && data.msg.startsWith('YoutubeDL initialization failed')) {
            showToast(data.msg)
          }
          break
        case 'scroll':
          if (!isForeground) break
          onScroll({ dy: data.dy, y: data.y, autoHideHeader, hideToolbarWhenScrolled })
          break
        case 'header-double-tap':
          if (!isForeground) break
          if (isAndroid && doubleTapToToggleHeader) {
            ui$.headerShown.set(!ui$.headerShown.get())
          }
          break
        case 'translate-block':
          if (!isWeb && translateComments && translationTargetLanguage && typeof data?.text === 'string') {
            ui$.translation.set({
              id: String(data.id || Date.now()),
              text: data.text,
              targetLanguage: translationTargetLanguage,
              x: Number(data.x) || 16,
              y: Number(data.y) || 96,
            })
          }
          break
        case 'open-watch':
          // A video link tapped in the browsing webview: the player takes it.
          if (isSplitWatchEnabled() && typeof data?.url === 'string' && isWatchUrl(data.url)) {
            openInPlayer(data.url)
          }
          break
        case 'open-page':
          // A link out of the video -- a channel, a playlist, search. The
          // browsing webview takes over and the player keeps playing behind it.
          if (typeof data?.url === 'string' && data.url) {
            openInBrowse(data.url)
          }
          break
        case 'onload':
          const webview = (source === 'player' ? playerRef.current : nativeRef.current) || ui$.webview.get()
          if (!isWeb) {
            // Desktop restores the last playing video through the tab url, so
            // this fallback is only for Android (and only fires when the
            // startup url above could not resolve the position).
            if (source !== 'player' || ui$.playerUrl.get()) {
              restoreLastPlaying(webview)
            }
            // The page may have started before the language was applied.
            executeQuietly(webview, menuLabelsScript())
            toggleShorts(hideShorts)
            syncUserStylesToWebview()
            syncBlocklistToWebview()
            syncSettingsToWebview()
          }
          break
        case 'add-queue':
          queue$.addBookmark(data)
          showToast(`Added to queue`)
          break
        case 'star':
          bookmarks$.addBookmark(newBookmark(data))
          showToast(`Saved to bookmarks`)
          break
        case 'progress': {
          // Straight from the page, so nothing here is trusted: a missing
          // duration would render the progress bar at NaN%, and an entry with
          // no video id cannot be deduped or resumed at all.
          const current = Number(data?.current)
          const duration = Number(data?.duration)
          if (!data?.videoId || !data?.url || !Number.isFinite(current) || current < 0) {
            break
          }
          history$.addHistory({
            videoId: String(data.videoId),
            url: String(data.url),
            // Kept off the payload when empty so a tick that could not read
            // them leaves what the entry already had.
            ...(data.title ? { title: String(data.title) } : {}),
            ...(data.thumbnail ? { thumbnail: String(data.thumbnail) } : {}),
            current,
            duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
          })
          break
        }
        case 'playback':
          // Desktop only; the main process holds the Discord connection.
          if (isWeb && settings$.discordPresence.peek()) {
            void mainClient.setDiscordPlayback(data)
          }
          break
        case 'play-state':
          if (source === 'player') {
            setPlayerPlaying(Boolean(ui$.playerUrl.get() && data?.playing))
          }
          break
        case 'playback-rate':
          if (typeof data?.playbackRate == 'number' && Number.isFinite(data.playbackRate)) {
            settings$.playbackRate.set(data.playbackRate)
          }
          break
        case 'playback-quality':
          if (typeof data?.playbackQuality == 'string') {
            settings$.playbackQuality.set(data.playbackQuality)
          }
          break
        case 'playback-next':
        case 'playback-end': {
          const manualNext = type === 'playback-next'
          const endedUrl =
            manualNext && typeof data?.url === 'string'
              ? data.url
              : source === 'player'
                ? ui$.playerPageUrl.get() || currentPageUrl
                : currentPageUrl
          const hasPlaylistParam = endedUrl.includes('list=')
          if (manualNext || !hasPlaylistParam) {
            const nextUrl = advanceQueue(endedUrl, { manual: manualNext, ytMusic: data?.ytMusic === true })
            if (nextUrl) {
              if (isWeb) {
                tabs$.updateTabUrl(nextUrl)
              } else if (splitWatchView && isWatchUrl(nextUrl)) {
                // Keep the player's current presentation when advancing the queue.
                openInPlayer(nextUrl, { keepMode: source === 'player' })
              } else {
                updateUrl(nextUrl)
              }
            } else if (manualNext) {
              // Skip in the page directly: NouTube.next() would bridge back here.
              const ref = source === 'player' ? playerRef.current : nativeRef.current
              ref?.executeJavaScript('NouTube.skipToNext()')
            }
          }
          break
        }
        case 'embed':
          ui$.embedVideoId.set(data)
          break
        case 'download':
          ui$.toolsModalUrl.set(data.url)
          ui$.toolsModalOpen.set(true)
          break
        case 'paste':
          openPastedUrl(data)
          break
        case 'load-error':
          // Recorded against the webview that raised it rather than dropped
          // when it is out of sight, so it is there if the user comes back to
          // that view -- only the foreground one is rendered.
          setLoadError(source, {
            url: data?.url || '',
            description: data?.description,
            canReload: data?.canReload !== false,
          })
          break
        case 'load-error-cleared':
          setLoadError(source, null)
          break
        case 'yt-music-desktop':
          if (settings$.desktopMode.get()) break
          settings$.desktopMode.set(true)
          if (isWeb) {
            tabs$.updateTabUrl('https://music.youtube.com')
          } else {
            ui$.url.set('https://music.youtube.com')
          }
          break
      }
    },
    [
      autoHideHeader,
      doubleTapToToggleHeader,
      translateComments,
      translationTargetLanguage,
      hideShorts,
      hideToolbarWhenScrolled,
      syncSettingsToWebview,
      syncBlocklistToWebview,
      syncUserStylesToWebview,
      toggleShorts,
      currentPageUrl,
      splitWatchView,
    ],
  )

  const onNativeMessage = async (e: { nativeEvent: { payload: string } }) => {
    const { payload } = e.nativeEvent
    const { type, data } = typeof payload == 'string' ? JSON.parse(payload) : payload
    onMessage(type, data, 'browse')
  }

  const onPlayerMessage = async (e: { nativeEvent: { payload: string } }) => {
    const { payload } = e.nativeEvent
    const { type, data } = typeof payload == 'string' ? JSON.parse(payload) : payload
    onMessage(type, data, 'player')
  }

  useEffect(() => {
    if (settings$.hideMixPlaylist.get() && !userStyles$.builtins['hide-mix-playlist'].enabled.get()) {
      userStyles$.setBuiltinEnabled('hide-mix-playlist', true)
    }
    if (settings$.hideShortsInNavbar.get() && !userStyles$.builtins['hide-shorts-navbar'].enabled.get()) {
      userStyles$.setBuiltinEnabled('hide-shorts-navbar', true)
    }
  }, [])

  useEffect(() => {
    const webview = nativeRef.current
    if (webview) {
      setBrowseWebview(webview)
      const url = ui$.url.get()
      // A link can arrive before this view mounts. The URL observer sends
      // watch links to the player, so the browsing view needs Home underneath.
      const browseUrl = isSplitWatchEnabled() && isWatchUrl(url) ? 'https://m.youtube.com/' : url
      ;(async () => {
        try {
          const location = await webview.executeJavaScript('document.location.href')
          if (location == 'about:blank') {
            webview.loadUrl(watchLoadUrl(browseUrl))
          }
        } catch (e) {
          webview.loadUrl(watchLoadUrl(browseUrl))
        }
      })()
    }
  }, [nativeRef])

  useObserveEffect(ui$.url, ({ value }) => {
    if (isWeb || !value) {
      return
    }
    if (skipFirstUrlObserve.current) {
      skipFirstUrlObserve.current = false
      return
    }
    try {
      if (new URL(value).pathname != '/' && !restored) {
        restored = true
      }
    } catch (e) {}
    if (isSplitWatchEnabled() && isWatchUrl(value)) {
      openInPlayer(value)
      return
    }
    if (isSplitWatchEnabled()) {
      // Anything that is not a video belongs to the browsing webview, so it
      // comes back to the front -- the player keeps playing behind it.
      openInBrowse(value)
      return
    }
    nativeRef.current?.loadUrl(watchLoadUrl(value))
  })

  // The player webview is mounted for the whole session once the split is on,
  // not created on the first video: building a WebView and its renderer is a
  // visible chunk of how long that first video takes to appear. It preloads
  // YouTube's home page at startup, and again whenever a video is closed.
  // Registering it hands over any video that was asked for before it attached.
  useEffect(() => {
    if (isWeb) {
      return
    }
    // Only registered here. Turning the split off has to tear the video down
    // first, and that runs in the effect below -- clearing the reference now
    // would leave it with nothing to pause or empty, and a video playing on
    // with no way to reach it.
    if (!splitWatchView) {
      return
    }
    setPlayerWebview(playerRef.current)
    warmPlayerWebview()
  }, [splitWatchView])

  // Two webviews, one media session: whichever view holds the video owns the
  // notification and the system media controls (see NouService.initialize).
  useEffect(() => {
    if (isWeb) {
      return
    }
    const owner = playerUrl ? playerRef.current : nativeRef.current
    if (owner) {
      // Retried while the view comes up: turning the split on while a video is
      // open mounts the player webview and claims for it in the same commit,
      // and a claim that lands before the native view exists leaves the
      // notification and the system media controls on the browsing webview.
      retryNativeViewCall(
        () => owner.claimMediaSession?.(),
        () => (ui$.playerUrl.get() ? playerRef.current : nativeRef.current) !== owner,
      )
    }
    syncBrowseMute()
  }, [playerUrl])

  useEffect(() => {
    syncForegroundWebview()
  }, [playerMode])

  // The player's error belongs to the video that failed. A new one starting --
  // or the player being torn down, which destroys the webview that raised it --
  // leaves nothing to clear it: the replacement view starts out with no error
  // to report cleared, so a stale one would cover every video after it.
  useEffect(() => {
    setLoadError('player', null)
  }, [playerUrl, splitWatchView, setLoadError])

  // Turning the split on while a video is open moves it into the player and
  // sends the browsing webview back to a page it owns.
  const previousSplitWatchView = useRef(splitWatchView)
  useEffect(() => {
    if (previousSplitWatchView.current === splitWatchView) return
    previousSplitWatchView.current = splitWatchView
    if (isWeb || !isAndroid) {
      return
    }
    if (!splitWatchView) {
      const url = ui$.playerPageUrl.get() || ui$.playerUrl.get() || ui$.browsePageUrl.get() || ui$.pageUrl.get()
      closePlayer()
      setPlayerWebview(null)
      // Reload even if no video was opened, removing the page's split handlers.
      nativeRef.current?.loadUrl(watchLoadUrl(url || 'https://m.youtube.com/'))
      return
    }
    const url = ui$.pageUrl.get() || ui$.browsePageUrl.get()
    if (isWatchUrl(url)) {
      openInPlayer(url)
    }
    // The role only reaches the page on its next load (see scriptOnStart).
    nativeRef.current?.loadUrl(
      settings$.isYTMusic.peek() ? 'https://music.youtube.com/' : 'https://m.youtube.com/',
    )
  }, [splitWatchView])

  useObserveEffect(settings$.hideShorts, ({ value }) => toggleShorts(value))
  useObserveEffect(settings$.sponsorBlock, () => syncSettingsToWebview())
  useObserveEffect(settings$.blockAds, () => syncSettingsToWebview())
  useObserveEffect(settings$.playbackRate, () => syncSettingsToWebview())
  useObserveEffect(settings$.playbackQuality, () => syncSettingsToWebview())
  useObserveEffect(settings$.loopVideo, () => syncSettingsToWebview())
  useObserveEffect(settings$.disableAutoplay, () => syncSettingsToWebview())
  useObserveEffect(settings$.miniPlayer, () => syncSettingsToWebview())
  useObserveEffect(settings$.pictureInPicture, () => syncSettingsToWebview())
  useObserveEffect(settings$.showDislikes, () => syncSettingsToWebview())
  useObserveEffect(settings$.showOriginalVideoTitle, () => syncSettingsToWebview())
  useObserveEffect(settings$.doubleTapToToggleHeader, () => syncSettingsToWebview())
  useObserveEffect(settings$.translateComments, () => syncSettingsToWebview())
  useObserveEffect(settings$.translationTargetLanguage, () => syncSettingsToWebview())
  useObserveEffect(settings$.useSystemCaptionStyle, () => syncSettingsToWebview())
  useObserveEffect(settings$.showMediaNotificationPrevButton, () => syncSettingsToWebview())
  useObserveEffect(settings$.showMediaNotificationNextButton, () => syncSettingsToWebview())
  useObserveEffect(settings$.showMediaNotificationRewindButton, () => syncSettingsToWebview())
  useObserveEffect(settings$.showMediaNotificationForwardButton, () => syncSettingsToWebview())

  // Track whether Android runs us on a desktop-class screen. The manual
  // desktop-site override only lasts for one such session, so drop it whenever
  // the mode flips.
  useEffect(() => {
    const apply = (systemDesktopMode: boolean) => {
      if (ui$.systemDesktopMode.get() == systemDesktopMode) {
        return
      }
      ui$.systemDesktopMode.set(systemDesktopMode)
      ui$.desktopModeOverride.set(undefined)
    }
    const subscription = addSystemDesktopModeListener(apply)
    // Subscribe first, then re-read: the native side only emits on a change, so
    // a display swap between the seed above and this line would otherwise leave
    // JS on the stale mode until the next real transition.
    apply(getSystemDesktopMode())
    return () => subscription?.remove?.()
  }, [])

  // In Picture-in-Picture the window is barely wider than the video, so the
  // toolbar and every overlay step aside and let the webview have all of it.
  useEffect(() => {
    const subscription = addPictureInPictureListener((active) => ui$.pictureInPicture.set(active))
    return () => subscription?.remove?.()
  }, [])

  // The webview applies a new user agent on the next load, so every change to
  // it -- desktop mode, the desktop-site toggle, a custom agent -- needs a
  // reload once the prop has been handed over.
  const previousUserAgentRef = useRef(userAgent)
  useEffect(() => {
    if (isWeb || previousUserAgentRef.current == userAgent) {
      return
    }
    previousUserAgentRef.current = userAgent
    // Fire and forget: the native call rejects if the view is between mounts,
    // and the fresh view loads with the new agent anyway.
    try {
      void getNoutube()
        ?.executeJavaScript?.('document.location.reload()')
        ?.catch?.(() => undefined)
    } catch {}
  }, [userAgent, getNoutube])

  // Changing the preferences in Android Settings has to reach the open webview
  // without a reload.
  useEffect(() => {
    const subscription = addSystemCaptionStyleListener(() => {
      if (settings$.useSystemCaptionStyle.get()) {
        syncSettingsToWebview()
      }
    })
    return () => subscription?.remove?.()
  }, [syncSettingsToWebview])

  useObserveEffect(settings$.preferH264, ({ previous }) => {
    if (previous === undefined) return
    const native = nativeRef.current
    if (native) {
      native.executeJavaScript('document.location.reload()')
    }
  })
  useObserveEffect(settings$.clickbaitThumbnail, ({ previous }) => {
    if (previous === undefined) return
    const native = nativeRef.current
    if (native) {
      native.executeJavaScript('document.location.reload()')
    }
  })
  useObserveEffect(userStyles$, () => syncUserStylesToWebview())
  useObserveEffect(blocklist$, () => syncBlocklistToWebview())

  const syncProxyToSession = useCallback(() => {
    if (!isWeb) return
    const settings = settings$.get()
    void mainClient.setProxy({
      enabled: settings.proxyEnabled,
      type: settings.proxyType,
      host: settings.proxyHost,
      port: settings.proxyPort,
      username: settings.proxyUsername,
      password: settings.proxyPassword,
    }).catch(() => showToast(t('settings.proxy.applyFailed')))
  }, [])

  useEffect(() => {
    syncProxyToSession()
  }, [syncProxyToSession])

  useObserveEffect(settings$.discordPresence, ({ value }) => {
    if (isWeb) {
      void mainClient.setDiscordPresence(Boolean(value))
    }
  })

  useObserveEffect(settings$.proxyEnabled, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })
  useObserveEffect(settings$.proxyType, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })
  useObserveEffect(settings$.proxyHost, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })
  useObserveEffect(settings$.proxyPort, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })

  useObserveEffect(settings$.proxyUsername, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })
  useObserveEffect(settings$.proxyPassword, ({ previous }) => {
    if (previous === undefined) return
    syncProxyToSession()
  })

  // Opening a queue video makes it the resume point, so finishing an unrelated
  // video later continues the queue there instead of from its first entry.
  const playingPageUrl = splitWatchView && playerUrl ? playerPageUrl || playerUrl : currentPageUrl
  useEffect(() => {
    trackQueuePlaying(playingPageUrl)
  }, [playingPageUrl])

  const onLoad = async (e: { nativeEvent: any }) => {
    ui$.translation.set(null)
    if (splitWatchView) {
      setSplitPageUrl('browse', e.nativeEvent.url)
      return
    }
    setPageUrl(e.nativeEvent.url)
  }

  const onPlayerLoad = async (e: { nativeEvent: any }) => {
    if (ui$.playerUrl.get()) {
      ui$.translation.set(null)
    }
    setSplitPageUrl('player', e.nativeEvent.url)
    // The load started the page over, so the mini presentation is gone with it.
    reapplyPlayerMode()
  }

  const togglePlayerPlaying = () => {
    const playing = playerPlaying
    setPlayerPlaying(!playing)
    void playerRef.current
      ?.executeJavaScript(playing ? 'window.NouTube?.pause?.()' : 'window.NouTube?.play?.()')
      ?.catch?.(() => undefined)
  }

  // Built once and handed to whichever wrapper is showing, so React keeps the
  // same native view across a mode change instead of remounting it.
  const playerView = (
    <>
      <GoogleLoginNotice url={playerPageUrl || playerUrl || ''} />
      <NouTubeView
        ref={playerRef}
        style={{
          flex: 1,
        }}
        useragent={userAgent}
        pullToRefreshEnabled={false}
        textZoom={defaultZoom}
        scriptOnStart={`window.isAndroid = true;\n${splitRolePrelude(splitWatchView, 'player', playerMini)}window.NouTubePlayerWarmup = window.NouTubePlayerWarmup || ${!playerUrl};\n${preludeJs}\n${contentJs}`}
        userScriptsOnStart={userScriptsOnStart}
        onLoad={onPlayerLoad}
        onMessage={onPlayerMessage}
      />
    </>
  )

  return (
    <>
      <View
        className={clsx(
          'flex-1 h-full overflow-hidden',
          isWeb && 'lg:flex-row',
          headerPosition === 'bottom' && 'flex-col-reverse',
        )}
      >
        {nIf(!pictureInPicture, <NouHeader getNoutube={getNoutube} />)}
        {nIf(isWeb, <SettingsModal />)}
        {isWeb ? (
          <View className="relative flex-1 min-h-0">
            {(blocklistSynced ? tabs : []).map((tab, index) => (
              <DesktopTabView
                key={tab.id}
                tab={tab}
                index={index}
                isActive={index === activeTabIndex}
                contentJs={contentJs}
                userAgent={userAgent}
                onMessage={onMessage}
                buildPrelude={buildPrelude}
              />
            ))}
          </View>
        ) : (
          <WebviewContainer headerPosition={headerPosition} nativeHeaderInset={nativeHeaderInset}>
            <GoogleLoginNotice url={splitWatchView ? browsePageUrl : currentPageUrl} />
            <View style={{ flex: 1 }} pointerEvents={playerFull ? 'none' : 'auto'}>
              <NouTubeView
                ref={nativeRef}
                style={{
                  flex: 1,
                }}
                useragent={userAgent}
                pullToRefreshEnabled={pullToRefreshEnabled}
                textZoom={defaultZoom}
                scriptOnStart={`window.isAndroid = true;\n${splitRolePrelude(splitWatchView, 'browse')}\n${preludeJs}\n${contentJs}`}
                userScriptsOnStart={userScriptsOnStart}
                onLoad={onLoad}
                onMessage={onNativeMessage}
              />
            </View>
            {/* One player webview in three presentations -- covering the app,
                shrunk into the mini player, or waiting offscreen. It is never
                unmounted between them, which is what keeps the video playing
                and makes going back to it free. Even offscreen it stays
                mounted: a detached view would read as a backgrounded app to the
                playback guard (see NouTubeView.onWindowVisibilityChanged). */}
            {nIf(
              splitWatchView,
              <PlayerFrame
                mode={playerUrl ? playerMode : 'hidden'}
                playing={playerPlaying}
                onTogglePlay={togglePlayerPlaying}
              >
                {playerView}
              </PlayerFrame>,
            )}
            {nIf(
              loadError && !pictureInPicture,
              // Above the player, which covers everything below it while shown.
              <View style={[StyleSheet.absoluteFill, { zIndex: 2 }]} pointerEvents="box-none">
                <PageLoadError
                  description={loadError?.description}
                  onRetry={() => {
                    // A failed post cannot be replayed through loadUrl, so fall back to the
                    // page the app last navigated to instead of re-requesting it as a GET --
                    // the one belonging to the view that failed, not ui$.url, which in the
                    // split tracks the browsing side.
                    const errored = splitWatchView && playerFull ? 'player' : 'browse'
                    const fallback = splitWatchView
                      ? (errored === 'player' ? ui$.playerPageUrl.get() : ui$.browsePageUrl.get()) ||
                        ui$.url.get()
                      : ui$.url.get()
                    const url = (loadError?.canReload && loadError.url) || fallback
                    setLoadError(errored, null)
                    const view = playerFull ? playerRef.current : nativeRef.current
                    view?.loadUrl(watchLoadUrl(url))
                  }}
                />
              </View>,
            )}
          </WebviewContainer>
        )}
        {nIf(
          embedVideoId,
          <EmbedVideoModal
            videoId={embedVideoId}
            scriptOnStart={`${isWeb ? 'window.isAndroid = false;' : 'window.isAndroid = true;'}\n${preludeJs}\n${contentJs}`}
            // Only the native view injects these; on web the props land on a
            // <webview> element as attributes.
            userScriptsOnStart={isWeb ? undefined : userScriptsOnStart}
            onClose={() => ui$.embedVideoId.set('')}
          />,
        )}
      </View>
    </>
  )
}
