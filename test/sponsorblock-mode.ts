// A fresh browser context keeps content-script globals isolated from other tests.
import { parseHTML } from 'linkedom'

const sponsorBlockMode = process.argv[2]
const { window, document } = parseHTML(
  '<html><body><div id="player-container-id"><div id="movie_player"><video></video></div></div></body></html>',
)
Object.defineProperty(document, 'location', { value: new URL('https://m.youtube.com/watch?v=abcdefghijk') })
const storage = new Map([['nou:settings', JSON.stringify({ sponsorBlock: true, sponsorBlockMode })]])
Object.assign(globalThis, {
  window, document, HTMLVideoElement: window.HTMLVideoElement,
  screen: { orientation: new EventTarget() },
  getComputedStyle: () => ({ position: 'static' }),
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
  fetch: async () => Response.json([{ category: 'sponsor', actionType: 'skip', segment: [15, 20] }]),
})
// linkedom events never reach the window, where the button's click is caught.
let onWindowClick: ((event: unknown) => void) | undefined
const addWindowListener = window.addEventListener.bind(window)
window.addEventListener = ((type: string, listener: any, options?: any) => {
  if (type === 'click') onWindowClick = listener
  else addWindowListener(type, listener, options)
}) as typeof window.addEventListener
const media = document.querySelector('video')!
// linkedom creates a generic HTMLElement for video.
Object.setPrototypeOf(media, window.HTMLVideoElement.prototype)

let current = 5
let state = 1
const seeks: number[] = []
const handlers: Record<string, (state: number) => Promise<void>> = {}
const el = Object.assign(document.getElementById('movie_player')!, {
  getPlayerState: () => state,
  getPlayerResponse: () => ({ videoDetails: { videoId: 'abcdefghijk', title: 'Example', lengthSeconds: '120' } }),
  getVideoUrl: () => document.location.href,
  getCurrentTime: () => current,
  unMute() {},
  seekTo: (seconds: number) => { seeks.push(seconds); current = seconds },
  addEventListener(name: string, handler: (state: number) => Promise<void>) { handlers[name] = handler },
  removeEventListener() {},
})
const { handleVideoPlayer } = await import('../content/player')
handleVideoPlayer(el)
await handlers.onStateChange(1)
await Bun.sleep(0)

const getButton = () => document.querySelector<HTMLButtonElement>('#player-container-id > #_nou_sb_skip')
const tick = async (time: number) => {
  current = time
  // Past the one-second throttle on progress.
  await Bun.sleep(1050)
  media.dispatchEvent(new window.Event('timeupdate'))
  return Boolean(getButton())
}

const before = await tick(5)
const inside = await tick(16)
const seeksInside = [...seeks]
const after = await tick(25)
const again = await tick(17)
const button = getButton()
if (button) onWindowClick?.({ target: button, stopImmediatePropagation() {} })
const afterClick = Boolean(getButton())
await tick(17)
// Paused from here on, so nothing but the events below can update the button.
storage.set('nou:settings', JSON.stringify({ sponsorBlock: false, sponsorBlockMode }))
window.dispatchEvent(new window.Event('noutube:settings'))
const afterOff = Boolean(getButton())
storage.set('nou:settings', JSON.stringify({ sponsorBlock: true, sponsorBlockMode }))
window.dispatchEvent(new window.Event('noutube:settings'))
const afterOn = Boolean(getButton())
state = 0
await handlers.onStateChange(0)
const afterEnd = Boolean(getButton())
console.log(JSON.stringify({ before, inside, after, again, afterClick, afterOff, afterOn, afterEnd, seeksInside, seeks }))
process.exit(0)
