export const FEED_REFRESH_INTERVAL = 2 * 3600 * 1000 // 2 hours
export const FEED_RETRY_INTERVAL = 10 * 60 * 1000 // 10 minutes

// A failed fetch (offline, or one of YouTube's intermittent 404/5xx responses)
// only backs off briefly. Treating it as fetched would hide new uploads for
// the whole refresh interval, even across app restarts.
export function isFeedFetchDue(fetchedAt: Date | undefined, failedAt: Date | undefined, now = Date.now()) {
  const fetched = new Date(fetchedAt ?? 0).valueOf()
  const failed = new Date(failedAt ?? 0).valueOf()
  return failed > fetched ? now - failed >= FEED_RETRY_INTERVAL : now - fetched >= FEED_REFRESH_INTERVAL
}
