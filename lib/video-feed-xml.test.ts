import { describe, expect, it } from 'bun:test'
import { parseVideoFeed } from './video-feed-xml'

const feedStart = '<feed xmlns="http://www.w3.org/2005/Atom"><title>Channel</title>'
const entry = '<entry><title>New upload</title><link rel="alternate" href="https://example.test/video"/></entry>'

describe('video feed XML', () => {
  it('rejects a truncated response even if the parser found a feed element', () => {
    expect(() => parseVideoFeed(feedStart)).toThrow()
    expect(() => parseVideoFeed(feedStart + entry)).toThrow()
  })

  it('accepts a complete feed with no videos', () => {
    expect(parseVideoFeed(feedStart + '</feed>')).toMatchObject({ title: 'Channel' })
    expect(parseVideoFeed(feedStart + '</feed>').entry).toBeUndefined()
  })

  it('preserves the entry and link attributes from a complete feed', () => {
    expect(parseVideoFeed(feedStart + entry + '</feed>').entry).toEqual({
      title: 'New upload',
      link: { rel: 'alternate', href: 'https://example.test/video' },
    })
  })
})
