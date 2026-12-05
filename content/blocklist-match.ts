import { blocklistChannelsMatch, blocklistTextMatches, blocklistTextsMatch, type BlocklistSnapshot } from '../lib/blocklist'

// Community posts, including reposts and the original post a repost embeds.
const postSelector = [
  'ytm-backstage-post-thread-renderer',
  'ytm-backstage-post-renderer',
  'ytm-post-renderer',
  'ytm-shared-post-renderer',
  'ytd-backstage-post-thread-renderer',
  'ytd-backstage-post-renderer',
  'ytd-post-renderer',
  'ytd-shared-post-renderer',
].join(',')

const channelLinkSelector =
  'a[href^="/@"],a[href^="/channel/"],a[href^="/c/"],a[href^="/user/"],a[href*="youtube.com/@"],a[href*="youtube.com/channel/"]'

export const itemSelector = [
  'ytm-media-item',
  'ytm-compact-video-renderer',
  'ytm-video-with-context-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-rich-item-renderer',
  'yt-lockup-view-model',
  'yt-lockup-metadata-view-model',
  postSelector,
].join(',')

function getText(el: Element | null | undefined) {
  return el?.textContent?.trim() || ''
}

function getTitleTexts(item: Element) {
  return [
    getText(item.querySelector('h3')),
    getText(item.querySelector('h4')),
    getText(item.querySelector('#video-title')),
    getText(item.querySelector('a#video-title')),
    getText(item.querySelector('.yt-lockup-metadata-view-model-wiz__title')),
    getText(item.querySelector('.yt-core-attributed-string[role="text"]')),
  ].filter(Boolean)
}

const linkTexts = (link: HTMLAnchorElement) => [link.textContent?.trim(), link.getAttribute('href') || '', link.href || '']

function getChannelTexts(item: Element) {
  const channelLinks = Array.from(item.querySelectorAll<HTMLAnchorElement>(channelLinkSelector))

  return [
    ...channelLinks.flatMap(linkTexts),
    getText(item.querySelector('.yt-lockup-metadata-view-model-wiz__metadata')),
    getText(item.querySelector('ytm-badge-and-byline-renderer')),
    getText(item.querySelector('ytd-channel-name')),
    getText(item.querySelector('#channel-name')),
  ].filter(Boolean)
}

// A post's header, and so its author, comes before its text: later links to
// other channels are mentions, which do not make the post theirs. The avatar
// and name in the header both link to the author, so all links to the first
// channel are read to get its name as well as its URL.
function getPostAuthorTexts(item: Element): string[] | null {
  const posts = [...(item.matches(postSelector) ? [item] : []), ...item.querySelectorAll(postSelector)]
  if (!posts.length) {
    return null
  }

  return posts
    .flatMap((post) => {
      const links = Array.from(post.querySelectorAll<HTMLAnchorElement>(channelLinkSelector))
      const author = links[0]?.getAttribute('href')
      return links.filter((link) => link.getAttribute('href') === author).flatMap(linkTexts)
    })
    .filter((text): text is string => Boolean(text))
}

export function itemMatches(item: Element, blocklist: BlocklistSnapshot) {
  // Keywords match titles, which posts do not have.
  const postAuthors = getPostAuthorTexts(item)
  if (postAuthors) {
    return blocklistChannelsMatch(postAuthors, blocklist.channels)
  }

  return (
    blocklistTextsMatch(getTitleTexts(item), blocklist.keywords) ||
    blocklistChannelsMatch(getChannelTexts(item), blocklist.channels) ||
    blocklistTextMatches(item.getAttribute('aria-label') || '', blocklist.keywords)
  )
}
