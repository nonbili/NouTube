import type { ElectronAPI } from '@electron-toolkit/preload'

interface NouTubeI {
  onMessage: (payload: string) => void
  notify: (title: string, author: string, seconds: number, thumbnail: string) => void
  notifyProgress: (playing: boolean, pos: number) => void
  // Added in app 0.6.8; guard before calling so older shells keep working.
  // They take window.NouTubeToken, which only the main frame is given.
  setBrightness?: (token: string, value: number) => void
  getBrightness?: (token: string) => number
  getVolumeSteps?: (token: string) => number
  getVolumeIndex?: (token: string) => number
  setVolumeIndex?: (token: string, index: number) => void
  canAutoResume?: (token: string) => boolean
  setPictureInPictureVideo?: (token: string, width: number, height: number) => void
}

declare global {
  interface Window {
    _lact: number
    isAndroid: boolean
    NouTubeIOS?: boolean
    NouTubeInitialSettings?: Record<string, unknown>
    NouTubeHideShorts?: boolean
    // False on iOS builds without the downloader; undefined means downloads are fine.
    NouTubeDownloads?: boolean
    // Translated by the app; undefined in the extension, which keeps English.
    NouTubeMenuLabels?: import('../lib/menu-labels').MenuLabels
    NouTubeBlocklist?: import('../lib/blocklist').BlocklistSnapshot
    NouTubeUserStyles?: import('../lib/user-styles').UserStylesSnapshot
    NouTubeI: NouTubeI
    NouTubeToken?: string
    // Real app visibility fed by NouTubeView.onWindowVisibilityChanged; the
    // page itself always reports "visible" (see NouWebView).
    NouTubeBackground?: boolean
    NouTubePip?: boolean
    // Timestamp of the last explicit fullscreen request; see content/player.ts.
    NouTubeFsIntent?: number
    NouTube: any
    trustedTypes: any
    electron: ElectronAPI
  }
}
