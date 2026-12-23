import { syncState, when } from '@legendapp/state'
import { bookmarks$, newBookmark, type Bookmark } from '@/states/bookmarks'
import { getPageType } from './page'
import { XMLParser } from 'fast-xml-parser'
import { mainClient } from './main-client'
import { feeds$ } from '@/states/feeds'
import { settings$ } from '@/states/settings'
import { fetchYouTubeChannelMetadata } from './youtube-channel'
import { getFeedNotificationVideos, getLatestFeedPublishedAt, type FeedNotificationUpdate } from './feed-notification-videos'
import { notifyFeedVideos } from './feed-notifications'
import { extractCommunityPosts, getChannelPostsUrl } from './feed-posts'
import { FEED_REFRESH_INTERVAL, FEED_RETRY_INTERVAL, isFeedFetchDue } from './feed-schedule'

let isFeederRunning = false
const fetchingChannelIds = new Set<string>()
// Bookmark id to the last metadata request, which downloads a full channel page.
const metadataAttemptedAt = new Map<string, number>()
type FetchChannelResult = 'success' | 'skipped' | 'already-running' | 'not-found' | 'http-error' | 'error'
export type RefreshChannelFeedResult = Exclude<FetchChannelResult, 'skipped'>

export async function feederLoop({ force = false }: { force?: boolean } = {}) {
  if (isFeederRunning) return
  isFeederRunning = true

  try {
    await when([
      syncState(feeds$).isPersistLoaded,
      syncState(bookmarks$).isPersistLoaded,
      syncState(settings$).isPersistLoaded,
    ])
    if (!settings$.feedsEnabled.get()) {
      return
    }

    const bookmarks = bookmarks$.bookmarks.get()
    let channels = bookmarks.filter((x) => {
      const pageType = getPageType(x.url)
      return !x.json.deleted && pageType?.home === 'yt' && pageType.type === 'channel'
    })

    const duplicateChannelIds = getDuplicateChannelIds(channels)

    // Update metadata sequentially and limit to avoid heavy initial hit
    const channelsToUpdate = channels
      .filter((x) => !x.json.id || !x.json.thumbnail || (!!x.json.id && duplicateChannelIds.has(x.json.id)))
      .filter((x) => force || isMetadataUpdateDue(x))
      .slice(0, 20)
    for (const channel of channelsToUpdate) {
      await updateChannelMetadata(channel)
      // Small delay between requests
      await new Promise((r) => setTimeout(r, 200))
    }

    if (channelsToUpdate.length) {
      channels = bookmarks.filter((x) => {
        const pageType = getPageType(x.url)
        return !x.json.deleted && pageType?.home === 'yt' && pageType.type === 'channel'
      })
    }

    const channelIds = Array.from(new Set(channels.map((x) => x.json.id!).filter(Boolean)))
    feeds$.setFeeds(channelIds)

    // Fetch RSS feeds sequentially to avoid overwhelming the app
    // A manual refresh must not claim success for channels it could not resolve.
    let success = !force || channels.every((x) => x.json.id)
    const notifications: FeedNotificationUpdate[] = []
    for (const id of channelIds) {
      const result = await fetchChannel(id, { force, onNewVideos: (update) => notifications.push(update) })
      if (result === 'error' || result === 'http-error' || result === 'not-found') success = false
      let requested = result !== 'skipped' && result !== 'already-running'
      if (settings$.feedPosts.get() && (await fetchChannelPosts(id, { force }))) {
        requested = true
      }
      // Small delay between requests. Skipped channels must not hold the loop,
      // which would turn away a manual refresh.
      if (requested) {
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    try {
      await notifyFeedVideos(notifications)
    } catch (error) {
      console.error('Feed notification failed:', error)
    }
    return success
  } catch (e) {
    console.error('feederLoop failed:', e)
    return false
  } finally {
    isFeederRunning = false
  }
}

export async function refreshChannelFeed(bookmarkId: string): Promise<RefreshChannelFeedResult> {
  if (!bookmarkId) {
    return 'error'
  }

  await when([syncState(feeds$).isPersistLoaded])

  const bookmark = bookmarks$.bookmarks.get().find((x) => x.id === bookmarkId)
  if (!bookmark || bookmark.json.deleted) {
    return 'error'
  }

  const pageType = getPageType(bookmark.url)
  if (pageType?.home !== 'yt' || pageType.type !== 'channel') {
    return 'error'
  }

  if (!bookmark.json.id) {
    await updateChannelMetadata(bookmark)
  }

  if (!bookmark.json.id) {
    return 'error'
  }

  const previousChannelId = bookmark.json.id
  let result = await fetchChannel(previousChannelId, { force: true })

  if (result === 'not-found') {
    await updateChannelMetadata(bookmark)
    const refreshedBookmark = bookmarks$.bookmarks.get().find((x) => x.id === bookmarkId)
    const refreshedChannelId = refreshedBookmark?.json.id

    if (refreshedChannelId && refreshedChannelId !== previousChannelId) {
      result = await fetchChannel(refreshedChannelId, { force: true })
    }
  }

  if (result === 'success' && settings$.feedPosts.get()) {
    const channelId = bookmarks$.bookmarks.get().find((x) => x.id === bookmarkId)?.json.id
    if (channelId) {
      await fetchChannelPosts(channelId, { force: true })
    }
  }

  return result === 'skipped' ? 'error' : result
}

// Without an id the feed cannot be fetched at all, so that is retried sooner
// than a missing thumbnail or a duplicate, which may never resolve.
function isMetadataUpdateDue(bookmark: Bookmark) {
  const interval = bookmark.json.id ? FEED_REFRESH_INTERVAL : FEED_RETRY_INTERVAL
  return Date.now() - (metadataAttemptedAt.get(bookmark.id) ?? 0) >= interval
}

async function updateChannelMetadata(bookmark: Bookmark) {
  metadataAttemptedAt.set(bookmark.id, Date.now())
  try {
    const metadata = await fetchYouTubeChannelMetadata(bookmark.url)
    let updated = false

    if (metadata.id && bookmark.json.id !== metadata.id) {
      bookmark.json.id = metadata.id
      updated = true
    }

    if (metadata.thumbnail && bookmark.json.thumbnail !== metadata.thumbnail) {
      bookmark.json.thumbnail = metadata.thumbnail
      updated = true
    }

    if (metadata.title && bookmark.title !== metadata.title) {
      bookmark.title = metadata.title
      updated = true
    }

    if (updated) {
      bookmarks$.saveBookmark(bookmark)
    }
  } catch (e) {
    console.error(`Failed to update metadata for ${bookmark.url}:`, e)
  }
}

function getDuplicateChannelIds(channels: Bookmark[]) {
  const counts = new Map<string, number>()
  for (const channel of channels) {
    if (!channel.json.id) {
      continue
    }
    counts.set(channel.json.id, (counts.get(channel.json.id) || 0) + 1)
  }

  return new Set(Array.from(counts.entries()).filter(([, count]) => count > 1).map(([id]) => id))
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
})

async function fetchChannel(
  id: string,
  { force = false, onNewVideos }: { force?: boolean; onNewVideos?: (update: FeedNotificationUpdate) => void } = {},
): Promise<FetchChannelResult> {
  if (!id) {
    return 'error'
  }

  feeds$.ensureFeed(id)

  const feed = feeds$.feeds.get().find((x) => x.id === id)
  if (!feed) {
    return 'error'
  }

  if (!force && !isFeedFetchDue(feed.fetchedAt, feed.failedAt)) {
    return 'skipped'
  }

  if (fetchingChannelIds.has(id)) {
    return 'already-running'
  }

  fetchingChannelIds.add(id)

  try {
    const feedUrl = new URL('https://www.youtube.com/feeds/videos.xml')
    feedUrl.searchParams.set('channel_id', id)
    // YouTube can cache a 404 for an existing channel's feed. A fresh query
    // keeps that stale response from hiding uploads until its cache expires.
    feedUrl.searchParams.set('_nou_ts', String(Date.now()))
    const response = await mainClient.fetchFeed(feedUrl.href)
    if (!response.ok) {
      console.warn(`Feed returned HTTP ${response.status} for channel: ${id}`)
      feeds$.saveFeed({ ...feed, failedAt: new Date() })
      return response.status === 404 ? 'not-found' : 'http-error'
    }

    if (!response.body) {
      console.warn(`Empty feed for channel: ${id}`)
      feeds$.saveFeed({ ...feed, failedAt: new Date() })
      return 'error'
    }

    const data = parser.parse(response.body)
    const entries = data?.feed?.entry
    if (!entries) {
      // Only a valid, empty feed establishes a baseline. An error response
      // or malformed XML must not make the next fetch alert for old uploads.
      if (!data?.feed) {
        feeds$.saveFeed({ ...feed, failedAt: new Date() })
        return 'error'
      }
      feeds$.saveFeed({ ...feed, fetchedAt: new Date(), latestPublishedAt: feed.latestPublishedAt ?? new Date(0) })
      return 'success'
    }

    const entryArray = Array.isArray(entries) ? entries : [entries]
    const bookmarks = entryArray.map((x: any) =>
      newBookmark({
        title: x.title,
        url: x.link.href,
        created_at: new Date(x.published),
        updated_at: new Date(x.updated),
        json: {
          id,
        },
      }),
    )
    const newVideos = getFeedNotificationVideos(bookmarks, feed.latestPublishedAt, feeds$.urls(), settings$.hideShorts.get())
    feeds$.importBookmarks(bookmarks)
    feeds$.saveFeed({
      ...feed,
      fetchedAt: new Date(),
      latestPublishedAt: getLatestFeedPublishedAt(bookmarks, feed.latestPublishedAt),
    })
    if (newVideos.length) {
      const channel = bookmarks$.bookmarks.get().find((bookmark) => !bookmark.json.deleted && bookmark.json.id === id)
      onNewVideos?.({ channel: channel?.title || data.feed.title || 'YouTube', count: newVideos.length })
    }
    return 'success'
  } catch (e) {
    console.error(`Failed to fetch channel ${id}:`, e)
    feeds$.saveFeed({ ...feed, failedAt: new Date() })
    return 'error'
  } finally {
    fetchingChannelIds.delete(id)
  }
}

// Opt-in, and tracked apart from the RSS fetch: it is a second, much larger
// request per channel, and it must run for channels whose RSS is still fresh
// when the setting is first turned on. A failure here never fails the feed.
// Resolves to whether a request was made.
async function fetchChannelPosts(id: string, { force = false }: { force?: boolean } = {}): Promise<boolean> {
  const feed = feeds$.feeds.get().find((x) => x.id === id)
  if (!feed) {
    return false
  }

  if (!force && !isFeedFetchDue(feed.postsFetchedAt, feed.postsFailedAt)) {
    return false
  }

  const key = `posts:${id}`
  if (fetchingChannelIds.has(key)) {
    return false
  }
  fetchingChannelIds.add(key)
  let fetched = false

  try {
    const response = await mainClient.fetchFeed(getChannelPostsUrl(id))
    if (response.ok && response.body) {
      const now = new Date()
      feeds$.importBookmarks(
        extractCommunityPosts(response.body, now).map((post) =>
          newBookmark({
            title: post.text,
            url: post.url,
            created_at: post.publishedAt,
            updated_at: now,
            json: { id, thumbnail: post.thumbnail },
          }),
        ),
      )
      fetched = true
    } else {
      console.warn(`Posts returned HTTP ${response.status} for channel: ${id}`)
    }
  } catch (e) {
    console.error(`Failed to fetch posts for channel ${id}:`, e)
  } finally {
    fetchingChannelIds.delete(key)
    const latest = feeds$.feeds.get().find((x) => x.id === id)
    if (latest) {
      feeds$.saveFeed({ ...latest, [fetched ? 'postsFetchedAt' : 'postsFailedAt']: new Date() })
    }
  }
  return true
}
