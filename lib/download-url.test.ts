import { describe, expect, it } from 'bun:test'
import { extractUrl, getPastedVideoUrl } from './download-url'

const A = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const B = 'https://www.youtube.com/watch?v=9bZkp7q19f0'

describe('extractUrl', () => {
  it('finds the link in shared text', () => {
    expect(extractUrl(` Some title ${A}\n`)).toBe(A)
    expect(extractUrl('https://example.com/video')).toBe('https://example.com/video')
  })

  it('leaves out the punctuation around the link', () => {
    expect(extractUrl(`Check this out (${A}).`)).toBe(A)
    expect(extractUrl(`<${A}>`)).toBe(A)
    expect(extractUrl('https://example.com/video_(1)')).toBe('https://example.com/video_(1)')
  })

  it('returns empty without a link', () => {
    expect(extractUrl('some copied text')).toBe('')
  })
})

describe('getPastedVideoUrl', () => {
  it('detects a paste into an empty input or over another url', () => {
    expect(getPastedVideoUrl('', A)).toBe(A)
    expect(getPastedVideoUrl(A, B)).toBe(B)
    expect(getPastedVideoUrl('', `Title ${A}`)).toBe(A)
  })

  it('takes the pasted link when the input already holds another one', () => {
    expect(getPastedVideoUrl(A, `${A}Another video https://youtu.be/9bZkp7q19f0`)).toBe('https://youtu.be/9bZkp7q19f0')
    expect(getPastedVideoUrl(A, `${A}${B}`)).toBe(B)
    expect(getPastedVideoUrl(A, `${B} ${A}`)).toBe(B)
    expect(getPastedVideoUrl(A, `${B}${A}`)).toBe(B)
    expect(getPastedVideoUrl(A, `${B}&si=abc${A}`)).toBe(`${B}&si=abc`)
    expect(getPastedVideoUrl(A, `${A} https://example.com/video`)).toBe('')
  })

  it('keeps the whole video id when it ends like the one it replaces', () => {
    const url = 'https://youtu.be/abcdefghijQ'
    expect(getPastedVideoUrl('https://youtu.be/dQw4w9WgXcQ', `Title ${url}`)).toBe(url)
  })

  it('does not reload the old video when another kind of link is added', () => {
    expect(getPastedVideoUrl(`${A}&si=1`, `${A}&si=1https://example.com/video`)).toBe('')
  })

  it('accepts an id pasted after the rest of the link', () => {
    expect(getPastedVideoUrl('https://youtu.be/', 'https://youtu.be/dQw4w9WgXcQ')).toBe('https://youtu.be/dQw4w9WgXcQ')
  })

  it('ignores typing, deleting and links that are not videos', () => {
    expect(getPastedVideoUrl(A.slice(0, -1), A)).toBe('')
    expect(getPastedVideoUrl(A, A.slice(0, -1))).toBe('')
    expect(getPastedVideoUrl(A, '')).toBe('')
    expect(getPastedVideoUrl('', 'https://example.com/watch?v=dQw4w9WgXcQ')).toBe('')
  })
})
