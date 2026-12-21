import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { queue$ } from '@/states/queue'
import { newBookmark } from '@/states/bookmarks'
import { history$ } from '@/states/history'
import { getNextQueueUrl, getQueueLaunchUrl, trackQueueEnded } from './queue'

const first = 'https://m.youtube.com/watch?v=YE7VzlLtp-4'
const second = 'https://m.youtube.com/watch?v=aqz-KE-bpKQ'

describe('getNextQueueUrl for media Next', () => {
  beforeEach(() => {
    queue$.bookmarks.set([newBookmark({ url: first }), newBookmark({ url: second })])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
  })

  afterEach(() => {
    queue$.bookmarks.set([])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
  })

  it('starts the manual queue when the current video belongs to another playlist', () => {
    expect(getNextQueueUrl('https://m.youtube.com/watch?v=h_D3VFfhvs4&list=RDh_D3VFfhvs4')).toBe(first)
  })

  it('advances within the queue even when the playing URL has playlist parameters', () => {
    expect(getNextQueueUrl(`${first}&list=PLexample&index=1`)).toBe(second)
  })

  it('resumes the queue after an unrelated video', () => {
    queue$.markEnded(first)
    expect(getNextQueueUrl('https://m.youtube.com/watch?v=h_D3VFfhvs4')).toBe(second)
  })

  it('does not start or resume an unrelated queue when autoplay is disabled', () => {
    const unrelated = 'https://m.youtube.com/watch?v=h_D3VFfhvs4'
    expect(getNextQueueUrl(unrelated, { resumeUnrelated: false })).toBeUndefined()
    queue$.markPlaying(first)
    expect(getNextQueueUrl(unrelated, { resumeUnrelated: false })).toBeUndefined()
    queue$.markEnded(first)
    expect(getNextQueueUrl(unrelated, { resumeUnrelated: false })).toBeUndefined()
  })

  it('still advances within the queue when autoplay is disabled', () => {
    trackQueueEnded(first)
    expect(getNextQueueUrl(`${first}&t=20`, { resumeUnrelated: false })).toBe(second)
    expect(getNextQueueUrl(second, { resumeUnrelated: false })).toBeUndefined()
  })

  it('leaves the queue once its last video was skipped', () => {
    queue$.markPlaying(second)
    trackQueueEnded(second)
    expect(getNextQueueUrl('https://music.youtube.com/watch?v=h_D3VFfhvs4&list=RDAMVMh_D3VFfhvs4')).toBeUndefined()
  })

  it('leaves YouTube Music to its own queue after an unrelated song', () => {
    const song = 'https://music.youtube.com/watch?v=h_D3VFfhvs4&list=RDAMVMh_D3VFfhvs4'
    expect(getNextQueueUrl(song)).toBeUndefined()
    queue$.markPlaying(first)
    expect(getNextQueueUrl(song)).toBeUndefined()
  })

  it('leaves YouTube Music to its own queue when the player names a www.youtube.com url', () => {
    expect(getNextQueueUrl('https://www.youtube.com/watch?v=h_D3VFfhvs4', { ytMusic: true })).toBeUndefined()
  })

  it('still advances within the queue on YouTube Music', () => {
    const musicFirst = 'https://music.youtube.com/watch?v=YE7VzlLtp-4'
    expect(getNextQueueUrl(musicFirst)).toBe(second)
  })

  it('allows the player fallback when the queue is exhausted or empty', () => {
    expect(getNextQueueUrl(second)).toBeUndefined()
    queue$.bookmarks.set([])
    expect(getNextQueueUrl(first)).toBeUndefined()
  })
})

describe('getQueueLaunchUrl', () => {
  const watched = (url: string, current: number) =>
    history$.bookmarks.set([
      {
        id: 'last',
        videoId: new URL(url).searchParams.get('v') || new URL(url).pathname.split('/').pop()!,
        url,
        title: 'last',
        duration: 600,
        current,
        updatedAt: Date.now(),
      },
    ])

  beforeEach(() => {
    queue$.bookmarks.set([newBookmark({ url: first }), newBookmark({ url: second })])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
    history$.bookmarks.set([])
  })

  afterEach(() => {
    queue$.bookmarks.set([])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
    history$.bookmarks.set([])
  })

  it('opens nothing for an empty queue', () => {
    queue$.bookmarks.set([])
    expect(getQueueLaunchUrl()).toBeUndefined()
  })

  it('starts at the top when nothing from the queue was played', () => {
    expect(getQueueLaunchUrl()).toBe(first)
  })

  it('moves on when the last queue video ended', () => {
    queue$.markEnded(first)
    expect(getQueueLaunchUrl()).toBe(second)
  })

  it('opens nothing when the queue was played through', () => {
    queue$.markEnded(second)
    expect(getQueueLaunchUrl()).toBeUndefined()
  })

  it('resumes an unfinished queue video at its last position', () => {
    queue$.markPlaying(second)
    watched(second, 120)
    expect(getQueueLaunchUrl()).toBe(`${second}&t=120s`)
  })

  it('reopens an unfinished queue video from the start when last playing is another video', () => {
    queue$.markPlaying(second)
    watched('https://m.youtube.com/watch?v=h_D3VFfhvs4', 120)
    expect(getQueueLaunchUrl()).toBe(second)
  })
  it('does not mistake one short for another', () => {
    const short = 'https://m.youtube.com/shorts/AAAAAAAAAAA'
    queue$.bookmarks.set([newBookmark({ url: short })])
    queue$.markPlaying(short)
    watched('https://m.youtube.com/shorts/BBBBBBBBBBB', 120)
    expect(getQueueLaunchUrl()).toBe(short)
  })
})
