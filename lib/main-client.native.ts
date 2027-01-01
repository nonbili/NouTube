import NouTubeViewModule from '@/modules/nou-tube-view'
import { StorageAccessFramework } from 'expo-file-system/legacy'
import { isAndroid } from './utils'
import { settings$ } from '@/states/settings'
import type { UpdateCheckResult } from '../desktop/src/main/lib/auto-update'
import type { TaskbarControlsState } from './taskbar-controls'

export type FormatOption = {
  formatId: string
  label: string
  description: string
  advanced?: boolean
  // Video-independent descriptor of what the option is, used to match a pinned format
  // against the options of the next video. Absent on the curated options, which have
  // stable format ids of their own.
  kind?: 'video' | 'audio'
  height?: number
  fps?: number
  codec?: string
}

export interface MainClient {
  clearData(): Promise<void> | void
  listFormats(url: string, useCookies: boolean): Promise<{ title: string; formats: FormatOption[] }>
  downloadVideo(url: string, formatId: string, outputDir: string, useCookies: boolean): Promise<void>
  cancelDownload(url: string): Promise<void> | void
  getDownloadsPath(): Promise<string>
  selectFolder(): Promise<string | null>
  openFolder(filePath: string): Promise<void> | void
  openFile(filePath: string): Promise<void> | void
  updateYtDlp(): Promise<void>
  fetchFeed(url: string): Promise<{ ok: boolean; status: number; statusText: string; body: string }>
  setCookie(cookie: string): Promise<void>
  setBlocklist(blocklist: unknown): Promise<void> | void
  setBlockAds(enabled: boolean): Promise<void> | void
  isUpdateSupported(): Promise<boolean>
  checkForUpdate(): Promise<UpdateCheckResult>
  quitAndInstall(): Promise<void> | void
  discordLogin(): Promise<{ loggedIn: boolean }>
  discordLogout(): Promise<void> | void
  getDiscordStatus(): Promise<{ loggedIn: boolean }> | { loggedIn: boolean }
  setTaskbarControls(state: TaskbarControlsState): Promise<void> | void
}

type NouTubeDownloadClient = {
  listFormats?: MainClient['listFormats']
  downloadVideo?: MainClient['downloadVideo']
  cancelDownload?: MainClient['cancelDownload']
  getDownloadsPath?: MainClient['getDownloadsPath']
  openFile?: MainClient['openFile']
  updateYtDlp?: MainClient['updateYtDlp']
  discordLogin?: MainClient['discordLogin']
  discordLogout?: MainClient['discordLogout']
  getDiscordStatus?: MainClient['getDiscordStatus']
}

const nativeModule = NouTubeViewModule as NouTubeDownloadClient

export const mainClient: MainClient = {
  async clearData() {},
  async listFormats(url, useCookies) {
    if (typeof nativeModule.listFormats !== 'function') {
      throw new Error('download API unavailable')
    }
    return nativeModule.listFormats(url, useCookies)
  },
  async downloadVideo(url, formatId, outputDir, useCookies) {
    if (typeof nativeModule.downloadVideo !== 'function') {
      throw new Error('download API unavailable')
    }
    return nativeModule.downloadVideo(url, formatId, outputDir, useCookies)
  },
  cancelDownload(url) {
    return nativeModule.cancelDownload?.(url)
  },
  async getDownloadsPath() {
    if (typeof nativeModule.getDownloadsPath !== 'function') {
      return ''
    }
    try {
      return await nativeModule.getDownloadsPath()
    } catch {
      return ''
    }
  },
  async selectFolder() {
    if (!isAndroid) return null
    const currentPath = settings$.downloadPath.peek()
    const result = await StorageAccessFramework.requestDirectoryPermissionsAsync(
      currentPath.startsWith('content://') ? currentPath : null,
    )
    return result.granted ? result.directoryUri : null
  },
  async openFolder() {},
  async openFile(filePath) {
    if (typeof nativeModule.openFile !== 'function') {
      return
    }
    return nativeModule.openFile(filePath)
  },
  async updateYtDlp() {
    if (typeof nativeModule.updateYtDlp !== 'function') {
      return
    }
    return nativeModule.updateYtDlp()
  },
  async fetchFeed(url) {
    // Route through the native module so the request honors the configured proxy;
    // RN's global fetch ignores the WebView ProxyController.
    if (typeof (NouTubeViewModule as { fetchFeed?: unknown }).fetchFeed === 'function') {
      return NouTubeViewModule.fetchFeed(url)
    }
    const res = await fetch(url)
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      body: await res.text(),
    }
  },
  async setCookie() {},
  async setBlocklist() {},
  async setBlockAds() {},
  async isUpdateSupported() {
    return false
  },
  async checkForUpdate() {
    return { status: 'not-available' }
  },
  async quitAndInstall() {},
  async discordLogin() {
    if (typeof nativeModule.discordLogin !== 'function') {
      return { loggedIn: false }
    }
    return nativeModule.discordLogin()
  },
  async discordLogout() {
    return nativeModule.discordLogout?.()
  },
  async getDiscordStatus() {
    return nativeModule.getDiscordStatus?.() ?? { loggedIn: false }
  },
  async setTaskbarControls() {},
}
