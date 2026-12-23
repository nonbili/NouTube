import type { RefreshChannelFeedResult } from '@/lib/feeder'
import { request } from '../messages'

/*
 * Replaces `@/lib/feed-refresh`. The background owns the feeds, and a page only
 * holds a projection of them, so fetching here would race its own runs. The
 * results come back to the page as a state change.
 */
export const refreshChannelFeed = (bookmarkId: string) =>
  request<RefreshChannelFeedResult>({ type: 'refresh-feeds', bookmarkId })

export const refreshAllFeeds = () => request<boolean | undefined>({ type: 'refresh-feeds' })
