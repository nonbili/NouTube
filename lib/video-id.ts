const VIDEO_ID = /^[\w-]{6,20}$/
const PATH_ID = /\/(?:shorts|embed|live|v)\/([\w-]{6,20})/

const YOUTUBE_HOSTS = ['youtube.com', 'youtube-nocookie.com', 'youtu.be']

// A watch-shaped URL on somebody else's domain is not a YouTube video: without this check the
// page would happily resolve the id against YouTube and the modal would offer the formats of an
// unrelated video, whose itags then go to yt-dlp along with the original URL.
const isYouTubeHost = (host: string) =>
  YOUTUBE_HOSTS.some((youtube) => host === youtube || host.endsWith(`.${youtube}`))

export const parseVideoId = (url: string): string => {
  try {
    const parsed = new URL(url)
    if (!isYouTubeHost(parsed.host)) return ''
    const fromQuery = parsed.searchParams.get('v')
    if (fromQuery && VIDEO_ID.test(fromQuery)) return fromQuery
    if (parsed.host === 'youtu.be' || parsed.host.endsWith('.youtu.be')) {
      const id = parsed.pathname.slice(1)
      return VIDEO_ID.test(id) ? id : ''
    }
    const fromPath = parsed.pathname.match(PATH_ID)?.[1]
    return fromPath ?? ''
  } catch {
    return ''
  }
}
