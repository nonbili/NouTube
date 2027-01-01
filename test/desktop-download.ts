// Run in a separate process so Electron mocks do not affect other tests.
import { mock } from 'bun:test'
import * as childProcess from 'node:child_process'

const mode = process.argv[2]
let invoke: (_event: unknown, name: string, ...args: unknown[]) => Promise<void>
const url = 'https://www.youtube.com/watch?v=abcdefghijk'
const outputDir = process.argv[3] ?? '/tmp'
const progress: unknown[] = []
let finish!: () => void
const finished = new Promise<void>((resolve) => { finish = resolve })
const spawn = childProcess.spawn

mock.module('electron', () => ({
  app: {}, BrowserWindow: class {}, safeStorage: {}, net: {}, session: {}, shell: {}, dialog: {},
  ipcMain: { handle(_channel: string, handler: typeof invoke) { invoke = handler } },
}))
mock.module('main/lib/intercept.js', () => ({
  setInterceptionBlockAds() {}, setInterceptionBlocklist() {},
}))
mock.module('main/lib/login-window.js', () => ({ openLoginWindow() {} }))
mock.module('main/lib/deeplink.js', () => ({ consumePendingDeeplinks() {} }))
mock.module('main/lib/proxy.js', () => ({ applyProxy() {}, getProxyUrl: () => null }))
mock.module('main/lib/discord.js', () => ({
  discordLogin() {}, discordLogout() {}, getDiscordStatus() {}, setDiscordPlayback() {}, setDiscordPresence() {},
}))
mock.module('main/lib/thumbar.js', () => ({ setTaskbarControls() {} }))
mock.module('main/lib/auto-update.js', () => ({
  isUpdateSupported: false, checkForUpdate() {}, quitAndInstall() {},
}))
mock.module('main/lib/ytdlp.js', () => ({
  async ensureYtDlp() {
    if (mode === 'setup') throw new Error('Failed to download yt-dlp: 503 Service Unavailable')
    return '/missing/noutube-test-yt-dlp'
  },
  updateYtDlp() {},
  canEmbedOpusThumbnail: () => true,
}))
mock.module('../desktop/src/main/ipc/ui', () => ({
  uiClient: { downloadProgress(payload: { done: boolean }) {
    progress.push(payload)
    if (payload.done) finish()
    if (mode === 'cancel') void invoke(null, 'cancelDownload', url)
  } },
}))
mock.module('child_process', () => ({
  ...childProcess,
  spawn(binary: string, args: string[], options: childProcess.SpawnOptions) {
    if (mode === 'missing') return spawn(binary, args)
    if (mode === 'cancel') {
      // A grandchild holds the output open, as ffmpeg does, so only killing the whole tree ends it.
      const base = `${outputDir}/Title [137+140]`
      const script = `
        const fs = require('fs')
        fs.writeFileSync(${JSON.stringify(`${base}.f137.mp4.part`)}, '')
        require('child_process').spawn(process.execPath, ['--eval', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit' })
        console.log(${JSON.stringify(`[download] Destination: ${base}.f137.mp4`)})
        setTimeout(() => {}, 20000)`
      return spawn(process.execPath, ['--eval', script], options)
    }
    const script = mode === 'success'
      ? 'console.log("[download] Destination: /tmp/example.mp4"); process.exit(0)'
      : 'console.error("ERROR: Requested format is not available"); process.exit(1)'
    return spawn(process.execPath, ['--eval', script])
  },
}))

const { initMainChannel } = await import('../desktop/src/main/ipc/main')
initMainChannel()
let error = ''
try {
  await invoke!(null, 'downloadVideo', url, 'bestaudio', outputDir, false)
} catch (e) {
  error = (e as Error).message
}
if (mode !== 'setup' && mode !== 'cancel') await finished
console.log(JSON.stringify({ error, progress }))
