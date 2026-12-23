import { readMediaReply } from '../lib/media-wait'

// Shorter waits are over before a new session would have started.
const MIN_WAIT_MS = 1500
const MAX_RETRIES = 2
// A reply that only asks to wait is around a hundred bytes.
const MAX_WAIT_REPLY = 2048

// One playback of a video. The player gives each a nonce of its own (cpn), a
// retry or the same video opened again included, so replies still on their way
// to an earlier one no longer count.
interface Session {
  videoId: string
  cpn: string
  retries: number
  started: boolean
  // Given up on for a new playback, which takes over the count of retries.
  reloaded: boolean
}
let session: Session | undefined

// The player and what it is on, as long as that is the page's video.
function watched() {
  const player = document.getElementById('movie_player') as any
  const data = player?.getVideoData?.()
  const url = new URL(location.href)
  if (!data?.video_id || !data.cpn || url.pathname !== '/watch' || url.searchParams.get('v') !== data.video_id) return
  return { player, videoId: data.video_id as string, cpn: data.cpn as string }
}

/* Even with the ad-free params, YouTube prepares some playbacks with an ad. Its
 * media server then holds the video back for as long as the ad would have been
 * up, 4 to 16 seconds, and asking again sooner does not help. The wait belongs
 * to that one playback session though: loading the video again gets a new one,
 * which usually starts right away.
 *
 * Call this with the url of a media request as it is made, while the player is
 * still on the video it is for. Returns what to pass the reply through, if it is worth watching. */
export function watchAdWait(mediaUrl: URL): ((response: Response) => Response) | undefined {
  const now = watched()
  if (!now) return
  const { videoId, cpn } = now
  // A request for something else, a video loaded ahead of time say.
  if (mediaUrl.searchParams.get('cpn') !== cpn) return
  if (session?.videoId !== videoId || session.cpn !== cpn) {
    const retries = session?.videoId === videoId && session.reloaded ? session.retries + 1 : 0
    session = { videoId, cpn, retries, started: false, reloaded: false }
  }
  const own = session
  // Only the start of a video is ever held back, so the rest streams untouched.
  if (own.started || own.reloaded || own.retries >= MAX_RETRIES) return

  return (response) => {
    if (!response.body || response.status !== 200) return response
    const chunks: Uint8Array[] = []
    let size = 0
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // Copied, as the player is free to do what it wants with its own.
        if (size <= MAX_WAIT_REPLY) {
          size += chunk.length
          if (size > MAX_WAIT_REPLY) own.started = true
          else chunks.push(chunk.slice())
        }
        controller.enqueue(chunk)
      },
      flush() {
        if (size > MAX_WAIT_REPLY) return
        const reply = new Uint8Array(size)
        let at = 0
        for (const chunk of chunks) {
          reply.set(chunk, at)
          at += chunk.length
        }
        const { media, waitMs } = readMediaReply(reply)
        if (media) own.started = true
        else if (waitMs >= MIN_WAIT_MS) setTimeout(() => reload(own))
      },
    }))
    const result = new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
    // The player follows the server's redirects by the url of the reply.
    Object.defineProperty(result, 'url', { value: response.url })
    return result
  }
}

// Player states of a video on its way to playing: unstarted and buffering.
const STARTING = [-1, 3]

function reload(own: Session) {
  const now = watched()
  // Whatever it was held back for, the user may have left or paused it since.
  if (own !== session || own.started || own.reloaded || now?.videoId !== own.videoId || now.cpn !== own.cpn) return
  const { player, videoId } = now
  if (!STARTING.includes(player.getPlayerState?.())) return
  own.reloaded = true
  player.loadVideoById?.({ videoId, startSeconds: player.getCurrentTime?.() || 0 })
}
