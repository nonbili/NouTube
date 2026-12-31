// A fresh browser context keeps content-script globals isolated from other tests.
import { jest } from 'bun:test'
import { parseHTML } from 'linkedom'

const mode = process.argv[2]
const progressOnly = mode === 'progress' || mode === 'ended-progress'
const pendingEnd = mode === 'pending-end'
const cached = mode === 'cached' || progressOnly || pendingEnd
const replace = cached || mode === 'replacement' || mode === 'ended'
const { window, document } = parseHTML('<html><body><div id="movie_player"><div class="ytp-progress-list"></div></div></body></html>')
const host = replace ? 'm.youtube.com' : 'www.youtube.com'
Object.defineProperty(document, 'location', { value: new URL(`https://${host}/watch?v=abcdefghijk`) })
const storage = new Map([['nou:settings', JSON.stringify({ sponsorBlock: true, playbackRate: 1.5, playbackQuality: 'hd720' })]])
let saves = 0
let unmutes = 0
let notifications = 0
let playbackEnds = 0
if (replace) {
  document.body.insertAdjacentHTML('beforeend', `
    <ytm-slim-video-information-renderer>
      <ytm-badge-supported-renderer></ytm-badge-supported-renderer>
    </ytm-slim-video-information-renderer>
  `)
  Object.assign(window, {
    NouTubeI: {
      onMessage(payload: string) {
        if (JSON.parse(payload).type === 'playback-end') playbackEnds++
      },
      notifyProgress() {},
      notify() { notifications++ },
    },
  })
}
Object.assign(globalThis, {
  window, document, HTMLVideoElement: window.HTMLVideoElement,
  screen: { orientation: new EventTarget() },
  getComputedStyle: () => ({ position: 'static' }),
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === 'nou:playing') saves++
      storage.set(key, value)
    },
    removeItem: (key: string) => storage.delete(key),
  },
})
const bar = document.querySelector('.ytp-progress-list')!
Object.defineProperty(bar, 'offsetWidth', { value: 400 })
const rates: number[] = []
const qualities: string[] = []
const handlers: Record<string, (state: number) => Promise<void>> = {}
let bindings = 0
const playerApi = {
  getPlayerState: () => -1,
  getPlayerResponse: () => ({ videoDetails: { videoId: 'abcdefghijk', title: 'Example', lengthSeconds: '120' } }),
  getVideoUrl: () => document.location.href,
  getCurrentTime: () => 55,
  getAvailablePlaybackRates: () => [1, 1.5, 2],
  setPlaybackRate: (rate: number) => rates.push(rate),
  setPlaybackQualityRange: (quality: string) => qualities.push(quality),
  unMute() { unmutes++ },
  addEventListener(name: string, handler: (state: number) => Promise<void>) {
    if (name === 'onStateChange') bindings++
    handlers[name] = handler
  },
  removeEventListener(name: string) { delete handlers[name] },
}
let el = Object.assign(document.getElementById('movie_player')!, playerApi)
const requests: ((response: Response) => void)[] = []
let reject!: (error: Error) => void
globalThis.fetch = (() => new Promise<Response>((resolve, fail) => { requests.push(resolve); reject = fail })) as unknown as typeof fetch
const { handleMutations, handleVideoPlayer } = await import('../content/player')
handleVideoPlayer(el)
const pending = handlers.onStateChange(1)
const beforeResponse = { rates: [...rates], qualities: [...qualities] }
if (mode === 'stale') el.remove()
const firstResponse = Response.json([{ category: 'sponsor', actionType: 'skip', segment: [15, 20] }])
if (cached) {
  requests[0](firstResponse)
  await pending
}
if (replace) {
  document.body.insertAdjacentHTML('beforeend', '<div id="_nou_livechat"></div>')
  let state = mode === 'ended' || mode === 'ended-progress' ? 0 : mode === 'cached' ? 2 : -1
  let current = state === 0 ? 120 : 0
  if (pendingEnd) {
    jest.useFakeTimers()
    state = 1
    current = 118
  }
  const replacement = Object.assign(document.createElement('div'), playerApi, {
    getCurrentTime: () => current,
    getPlayerState: () => state,
  })
  replacement.id = 'movie_player'
  replacement.innerHTML = '<video></video><div class="ytp-progress-list"></div>'
  // linkedom creates a generic HTMLElement for video.
  const media = replacement.querySelector('video')!
  Object.setPrototypeOf(media, window.HTMLVideoElement.prototype)
  Object.defineProperty(replacement.querySelector('.ytp-progress-list')!, 'offsetWidth', { value: 400 })
  el.replaceWith(replacement)
  el = replacement
  handleMutations([])
  handleMutations([])
  if (pendingEnd) {
    // Leave a trailing save in the five-second throttle window.
    current = 119
    media.dispatchEvent(new window.Event('timeupdate'))
    state = 0
    current = 120
  }
  const events = []
  if (!progressOnly) events.push(handlers.onStateChange(state))
  if (progressOnly || mode === 'ended') media.dispatchEvent(new window.Event('timeupdate'))
  if (mode === 'replacement') events.push(handlers.onStateChange(1))
  // The replacement finishes before the original request for the same video.
  for (const respond of requests.slice(1)) {
    respond(Response.json([{ category: 'sponsor', actionType: 'skip', segment: [30, 40] }]))
  }
  await Promise.all(events)
  if (pendingEnd) {
    jest.advanceTimersByTime(6000)
    jest.useRealTimers()
  }
}
if (mode === 'failure') reject(new Error('SponsorBlock offline'))
else if (!cached) requests[0](firstResponse)
await pending
const overlays = document.querySelectorAll('._nou_sb_segments').length
const marker = document.querySelector<HTMLElement>('._nou_sb_segment')?.style.left
;(el as typeof el & { __nouPlayerCleanup(): void }).__nouPlayerCleanup()
const resume = JSON.parse(storage.get('nou:playing') ?? '{}').current
const audioButtons = document.querySelectorAll('#_nou_audio_btn').length
const chatOpen = !!document.querySelector('#_nou_livechat')
console.log(JSON.stringify({
  beforeResponse, rates, qualities, overlays, marker, bindings, saves, requests: requests.length,
  resume, unmutes, notifications, playbackEnds, audioButtons, chatOpen,
}))
