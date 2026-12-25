import { parseVideoId } from './list-formats'

/* Pulls the link out of shared text such as "Video title https://youtu.be/...". Any site is
 * accepted, since yt-dlp is not limited to YouTube. */
export const extractUrl = (text: string) => {
  const url = text.match(/https?:\/\/[^\s<>"]+/i)?.[0] ?? ''
  // Punctuation of the sentence around the link, unless the link has brackets of its own.
  return url.replace(/[([{]/.test(url) ? /[.,;:!?']+$/ : /[.,;:!?')\]}]+$/, '')
}

/* Length of the text an edit put in, whatever it replaced. */
const getInsertedLength = (prev: string, next: string) => {
  const maxCommon = Math.min(prev.length, next.length)
  let start = 0
  while (start < maxCommon && prev[start] === next[start]) start++
  let end = 0
  while (end < maxCommon - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++
  return next.length - start - end
}

/* Returns the video URL when an edit of the input looks like a paste, i.e. it inserted more than
 * one character at once, so formats can load without another tap. Empty for ordinary typing. */
export const getPastedVideoUrl = (prev: string, next: string) => {
  if (getInsertedLength(prev, next) < 2) return ''

  // A link pasted right before or after the old text is the one that counts. In any other case
  // the whole text is searched: links share characters, so a diff could cut a video id short.
  let added = ''
  if (next.startsWith(prev)) added = next.slice(prev.length)
  else if (next.endsWith(prev)) added = next.slice(0, next.length - prev.length)

  const url = extractUrl(added) || extractUrl(next)
  return parseVideoId(url) ? url : ''
}
