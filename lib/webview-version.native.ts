import NouTubeViewModule from '@/modules/nou-tube-view'

// Read once: Android restarts the app when its WebView is updated.
export const webviewChromeVersion: number | null = NouTubeViewModule.getWebViewChromeVersion?.() ?? null
