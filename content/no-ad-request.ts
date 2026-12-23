import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import { noAdPlayerJson, noAdWatchUrl } from '../lib/no-ad-request'
import { isRouterLink } from './split-link'

// Keep gzip bodies gzipped so XHR can retain its existing Content-Encoding.
// This is synchronous as send() must also keep supporting synchronous XHRs.
export function noAdRequestBody(endpoint: string, body: unknown): string | Uint8Array | null {
  try {
    if (typeof body === 'string') return noAdPlayerJson(endpoint, body)
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) :
      ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : null
    if (!bytes) return null
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b
    const json = noAdPlayerJson(endpoint, strFromU8(gzipped ? gunzipSync(bytes) : bytes))
    return json === null ? null : gzipped ? gzipSync(strToU8(json)) : json
  } catch {
    // A new payload format must not prevent playback.
    return null
  }
}

export async function noAdFetchArgs(args: Parameters<typeof fetch>): Promise<Parameters<typeof fetch>> {
  const [input, init] = args
  const url = new URL(input instanceof Request ? input.url : input.toString(), location.href)
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) return args
  const endpoint = url.pathname.match(/^\/youtubei\/v1\/(player|get_watch)$/)?.[1]
  if (!endpoint) return args
  try {
    const request = new Request(input instanceof Request ? input.clone() : url.href, init)
    if (request.method !== 'POST') return args
    const body = noAdRequestBody(endpoint, await request.clone().arrayBuffer())
    if (body !== null) return [new Request(request, { body: body as BodyInit })]
  } catch {}
  return args
}

export function installNoAdWatchLinks(navigateWatch: (url: string) => void) {
  // Reload and back/forward can bypass both native loadUrl and link clicks.
  // A document restored with our old parameter must respect the current opt-out.
  if (window.NouTube?.getSettings?.()?.blockAds === false) {
    const current = new URL(location.href)
    const cleaned = noAdWatchUrl(current.href, false)
    if (cleaned && cleaned !== current.href) location.replace(cleaned)
  }
  // Modify the destination before either YouTube's router or the browser sees
  // the click. Native-issued document loads are covered by watchLoadUrl too.
  document.addEventListener('click', (event) => {
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined
    if (!link) return
    const blockAds = window.NouTube?.getSettings?.()?.blockAds !== false
    const url = noAdWatchUrl(link.href, blockAds)
    if (!url) return
    link.href = url
    if (blockAds && opensAnotherVideo(event, link)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      navigateWatch(url)
    }
  }, true)
}

// YouTube opens its own links (the recommendations under a video, say) from the
// data behind them, not the href, through get_watch. The media server answers
// those with a wait of 4 seconds and up before the first frame, the ad-free
// params in the request notwithstanding. A bare link to the same video has the
// router fetch /watch instead, where they still work.
function opensAnotherVideo(event: MouseEvent, link: HTMLAnchorElement) {
  if (location.host !== 'm.youtube.com' || isRouterLink(link)) return false
  // The browsing half of the split view hands its links to the app.
  if ((window as any).NouTubeRole === 'browse') return false
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return false
  // A button inside the link, or a link meant for another window, is not this.
  if (link.target === '_blank') return false
  const path = event.composedPath() as unknown[] as Element[]
  if (path.slice(0, path.indexOf(link)).some((node) => node.tagName === 'BUTTON')) return false
  // A timestamp of the video being watched is a seek, which the page handles.
  const videoId = new URL(link.href).searchParams.get('v')
  return Boolean(videoId) && videoId !== new URL(location.href).searchParams.get('v')
}
