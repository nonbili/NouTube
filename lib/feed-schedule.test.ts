import { describe, expect, it } from 'bun:test'
import { FEED_REFRESH_INTERVAL, FEED_RETRY_INTERVAL, isFeedFetchDue } from './feed-schedule'

const now = Date.UTC(2026, 11, 23)
const ago = (ms: number) => new Date(now - ms)

describe('isFeedFetchDue', () => {
  it('fetches a channel that was never fetched', () => {
    expect(isFeedFetchDue(new Date(0), undefined, now)).toBe(true)
    expect(isFeedFetchDue(undefined, undefined, now)).toBe(true)
  })

  it('waits for the refresh interval after a success', () => {
    expect(isFeedFetchDue(ago(FEED_REFRESH_INTERVAL - 1), undefined, now)).toBe(false)
    expect(isFeedFetchDue(ago(FEED_REFRESH_INTERVAL), undefined, now)).toBe(true)
  })

  it('retries soon after a failure', () => {
    const stale = ago(FEED_REFRESH_INTERVAL * 8)
    expect(isFeedFetchDue(stale, ago(FEED_RETRY_INTERVAL - 1), now)).toBe(false)
    expect(isFeedFetchDue(stale, ago(FEED_RETRY_INTERVAL), now)).toBe(true)
  })

  it('retries soon when a forced refresh fails on a fresh feed', () => {
    const fresh = ago(FEED_RETRY_INTERVAL * 2)
    expect(isFeedFetchDue(fresh, ago(FEED_RETRY_INTERVAL - 1), now)).toBe(false)
    expect(isFeedFetchDue(fresh, ago(FEED_RETRY_INTERVAL), now)).toBe(true)
  })

  it('keeps a fresh feed after an older failure', () => {
    expect(isFeedFetchDue(ago(1000), ago(FEED_RETRY_INTERVAL * 2), now)).toBe(false)
  })
})
