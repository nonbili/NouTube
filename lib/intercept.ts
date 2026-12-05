import {
  blocklistChannelsMatch,
  blocklistTextMatches,
  blocklistTextsMatch,
  normalizeBlocklist,
  type BlocklistSnapshot,
} from './blocklist'

const keys = ['adBreakHeartbeatParams', 'adPlacements', 'adSlots', 'playerAds']

export const RE_INTERCEPT = new RegExp('^/youtubei/v1/(browse|get_watch|next|player|reel|search)')

interface TransformOptions {
  hideShorts?: boolean
  showOriginalVideoTitle?: boolean
  // Ad blocking is a separate choice from background playback: a user can keep
  // the intercept running and still let ads through to support creators.
  blockAds?: boolean
}

const blocksAds = (options: TransformOptions) => options.blockAds !== false

export function transformGetWatchResponse(text: string, options: TransformOptions = {}) {
  const data = JSON.parse(text)
  for (const entry of data) {
    if (entry.playerResponse) filterPlayerResponse(entry.playerResponse, options)
  }
  rewriteOriginalTitles(data, options)
  return JSON.stringify(data)
}

function stripAdKeys(data: any) {
  keys.forEach((key) => delete data[key])
  return data
}

/* A player response wherever it comes from: a request the page made, or the one
 * the watch page embeds for its first video (see content/intercept.ts). */
export function filterPlayerResponse(data: any, options: TransformOptions = {}) {
  if (blocksAds(options)) {
    stripAdKeys(data)
  }
  applyPlayerResponseOriginalTitle(data, options)
  rewriteOriginalTitles(data, options)
  return data
}

export function transformPlayerResponse(text: string, _blocklist?: BlocklistSnapshot, options: TransformOptions = {}) {
  return JSON.stringify(filterPlayerResponse(JSON.parse(text), options))
}

export function transformSearchResponse(text: string, blocklist?: BlocklistSnapshot, options: TransformOptions = {}) {
  const data = JSON.parse(text) as SearchResponse
  const hideShorts = options.hideShorts !== false
  rewriteOriginalTitles(data, options)
  const sectionListRenderer =
    // mobile
    data.contents?.sectionListRenderer ||
    // desktop
    data.contents?.twoColumnSearchResultsRenderer?.primaryContents.sectionListRenderer
  const itemSectionRenderer =
    sectionListRenderer?.contents[0].itemSectionRenderer ||
    data.onResponseReceivedCommands?.[0].appendContinuationItemsAction?.continuationItems?.[0].itemSectionRenderer

  if (itemSectionRenderer) {
    itemSectionRenderer.contents = itemSectionRenderer.contents
      .map((x) => transformSectionListItem(x, blocklist, hideShorts))
      .filter(Boolean) as any
  }
  filterListResponse(data, blocklist, { ...options, hideShorts })
  return JSON.stringify(data)
}

export function transformBrowseResponse(
  text: string,
  blocklist?: BlocklistSnapshot,
  options: TransformOptions = {},
) {
  const data = JSON.parse(text)
  rewriteOriginalTitles(data, options)
  filterListResponse(data, blocklist, options)
  return JSON.stringify(data)
}

// The Shorts feed: reel/reel_watch_sequence lists the upcoming shorts (ads are
// entries of their own), reel/reel_item_watch describes a single one.
export function transformReelResponse(text: string, blocklist?: BlocklistSnapshot, options: TransformOptions = {}) {
  const data = JSON.parse(text)
  if (blocksAds(options) && data?.playerResponse && typeof data.playerResponse === 'object') {
    stripAdKeys(data.playerResponse)
  }
  rewriteOriginalTitles(data, options)
  filterListResponse(data, blocklist, options)
  return JSON.stringify(data)
}

function transformSectionListItem(item: SectionListItem, blocklist: BlocklistSnapshot | undefined, hideShorts: boolean) {
  if (hideShorts && isShortsItem(item)) {
    return undefined
  }
  if (itemMatchesBlocklist(item, blocklist)) {
    return undefined
  }
  return item
}

export function filterListResponse(data: any, blocklist?: BlocklistSnapshot, options: TransformOptions = {}) {
  if (!data || typeof data !== 'object') {
    return
  }

  const dropAds = blocksAds(options)
  for (const key of Object.keys(data)) {
    const value = data[key]
    if (Array.isArray(value)) {
      data[key] = value.filter(
        (item) =>
          !(dropAds && isAdItem(item)) &&
          !(options.hideShorts && isShortsItem(item)) &&
          !itemMatchesBlocklist(item, blocklist),
      )
      data[key].forEach((item: any) => filterListResponse(item, blocklist, options))
    } else if (value && typeof value === 'object') {
      filterListResponse(value, blocklist, options)
    }
  }
}

// Only inspect the card itself and known card wrappers. A recursive URL search
// would also discard ordinary videos with a Shorts link in their menu/metadata.
function isShortsItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false
  const candidates = [item, item.richItemRenderer?.content, item.richSectionRenderer?.content].filter(Boolean)
  return candidates.some((card) => {
    if (card.reelShelfRenderer || card.reelItemRenderer || card.shortsLockupViewModel || card.shortsShelfViewModel) {
      return true
    }
    if (card.richShelfRenderer?.isShorts) return true
    if (card.gridShelfViewModel?.contents?.some((child: any) => child.shortsLockupViewModel)) return true
    const renderer = card.videoWithContextRenderer || card.videoRenderer || card.compactVideoRenderer ||
      card.gridVideoRenderer || card.lockupViewModel
    const endpoint = renderer?.navigationEndpoint || renderer?.onTap?.innertubeCommand ||
      renderer?.rendererContext?.commandContext?.onTap?.innertubeCommand
    const url = endpoint?.commandMetadata?.webCommandMetadata?.url
    return Boolean(endpoint?.reelWatchEndpoint || (typeof url === 'string' && /^\/shorts(?:\/|\?|$)/.test(url)))
  })
}

// Renderers that carry an ad/promo instead of real content. Dropping the whole
// list item (rather than hiding it with css) also removes the grid cell, which
// is what leaves a blank tile in the home feed.
const AD_RENDERER_KEYS = [
  'adSlotRenderer',
  'adsEngagementPanelRenderer',
  'bannerPromoRenderer',
  'brandVideoShelfRenderer',
  'brandVideoSingletonRenderer',
  'carouselAdRenderer',
  'compactPromotedItemRenderer',
  'compactPromotedVideoRenderer',
  'displayAdRenderer',
  'inFeedAdLayoutRenderer',
  'mealbarPromoRenderer',
  'primetimePromoRenderer',
  'promotedSparklesTextSearchRenderer',
  'promotedSparklesWebRenderer',
  'promotedVideoRenderer',
  'searchPyvRenderer',
  'statementBannerRenderer',
]

function isAdItem(item: any): boolean {
  if (!item || typeof item !== 'object') {
    return false
  }

  // An ad in the Shorts feed is a regular reel entry flagged as an ad.
  if (item.command?.reelWatchEndpoint?.adClientParams?.isAd) {
    return true
  }

  // Wrappers keep the ad one level down, e.g. richItemRenderer.content.adSlotRenderer.
  const candidates = [
    item,
    item.richItemRenderer?.content,
    item.richSectionRenderer?.content,
    item.itemSectionRenderer?.contents?.length === 1 ? item.itemSectionRenderer.contents[0] : undefined,
  ].filter(Boolean)

  return candidates.some((candidate) => AD_RENDERER_KEYS.some((key) => candidate[key]))
}

function itemMatchesBlocklist(item: any, blocklist?: BlocklistSnapshot) {
  const normalized = normalizeBlocklist(blocklist)
  if (!normalized.channels.length && !normalized.keywords.length) {
    return false
  }

  return (
    getDirectRenderers(item).some((renderer) => rendererMatchesBlocklist(renderer, normalized)) ||
    getPostRenderers(item).some((renderer) => postMatchesBlocklist(renderer, normalized))
  )
}

// Community posts (including polls) in the home feed and on channel pages.
function getPostRenderers(item: any): any[] {
  if (!item || typeof item !== 'object') {
    return []
  }

  return [item, item.richItemRenderer?.content].filter(Boolean).flatMap((card) => {
    const post = card.backstagePostThreadRenderer?.post ?? card
    return [post.backstagePostRenderer, post.sharedPostRenderer, post.postRenderer].filter(Boolean)
  })
}

// Only the author is checked: channels mentioned in the post text or poll
// choices do not make it theirs. A repost is blocked by either channel.
// Keywords match titles, which posts do not have.
function postMatchesBlocklist(renderer: any, blocklist: BlocklistSnapshot): boolean {
  const author = renderer.authorText ?? renderer.displayName
  const endpoint = renderer.authorEndpoint ?? renderer.endpoint
  const { ids, urls, names } = findBrowseEndpoints({ author, endpoint })
  const channelTexts = [textFromNode(author), ...names, ...urls, ...ids]
  const original = renderer.originalPost?.backstagePostRenderer

  return (
    blocklistChannelsMatch(channelTexts, blocklist.channels) ||
    Boolean(original && postMatchesBlocklist(original, blocklist))
  )
}

function getDirectRenderers(item: any): any[] {
  if (!item || typeof item !== 'object') {
    return []
  }

  const renderers = [
    item.videoRenderer,
    item.compactVideoRenderer,
    item.gridVideoRenderer,
    item.videoWithContextRenderer,
    item.reelItemRenderer,
    item.lockupViewModel,
    item.richItemRenderer?.content?.videoRenderer,
    item.richItemRenderer?.content?.lockupViewModel,
  ].filter(Boolean)

  return renderers.length ? renderers : []
}

function rendererMatchesBlocklist(renderer: any, blocklist: BlocklistSnapshot) {
  const titleTexts = extractTitleTexts(renderer)
  const channelTexts = extractChannelTexts(renderer)

  return (
    blocklistTextsMatch(titleTexts, blocklist.keywords) ||
    blocklistChannelsMatch(channelTexts, blocklist.channels)
  )
}

function extractTitleTexts(renderer: any): string[] {
  return [
    textFromNode(renderer?.title),
    textFromNode(renderer?.headline),
    renderer?.metadata?.lockupMetadataViewModel?.title?.content,
  ].filter(Boolean)
}

function findBrowseEndpoints(
  node: any,
  results: { ids: Set<string>; urls: Set<string>; names: Set<string> } = {
    ids: new Set(),
    urls: new Set(),
    names: new Set(),
  },
) {
  if (!node || typeof node !== 'object') {
    return results
  }

  if (node.browseEndpoint) {
    const { browseId, canonicalBaseUrl } = node.browseEndpoint
    if (typeof browseId === 'string' && browseId) {
      results.ids.add(browseId)
    }
    if (typeof canonicalBaseUrl === 'string' && canonicalBaseUrl) {
      results.urls.add(canonicalBaseUrl)
    }
  }

  if (typeof node.text === 'string' && node.text && node.navigationEndpoint?.browseEndpoint) {
    results.names.add(node.text)
  }

  for (const key of Object.keys(node)) {
    findBrowseEndpoints(node[key], results)
  }

  return results
}

function extractChannelTexts(renderer: any): string[] {
  const endpoints = findBrowseEndpoints(renderer)
  const texts = [
    ...endpoints.names,
    ...endpoints.urls,
    ...endpoints.ids,
  ]

  if (texts.length === 0) {
    return [
      textFromNode(renderer?.ownerText),
      textFromNode(renderer?.shortBylineText),
      textFromNode(renderer?.longBylineText),
      textFromNode(renderer?.owner?.videoOwnerRenderer?.title),
      renderer?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl,
      renderer?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId,
      renderer?.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl,
      renderer?.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId,
      renderer?.metadata?.lockupMetadataViewModel?.metadata?.content,
      renderer?.contentMetadata?.runs?.map((run: any) => run?.text).join(' '),
    ].filter(Boolean)
  }

  return texts
}

function textFromNode(node: any): string {
  if (!node) {
    return ''
  }
  if (typeof node === 'string') {
    return node
  }
  if (typeof node.simpleText === 'string') {
    return node.simpleText
  }
  if (typeof node.content === 'string') {
    return node.content
  }
  if (Array.isArray(node.runs)) {
    return node.runs.map((run: any) => run?.text || '').join('')
  }
  return ''
}

function applyPlayerResponseOriginalTitle(data: any, options: TransformOptions) {
  if (!options.showOriginalVideoTitle) {
    return
  }

  const originalTitle = textFromNode(data?.videoDetails?.title)
  if (!originalTitle) {
    return
  }

  setTextNode(data?.microformat?.playerMicroformatRenderer?.title, originalTitle)
  setTextNode(data?.videoDetails?.title, originalTitle)
}

function rewriteOriginalTitles(data: any, options: TransformOptions) {
  if (!options.showOriginalVideoTitle || !data || typeof data !== 'object') {
    return
  }

  walk(data, (node) => {
    for (const renderer of getDirectRenderers(node)) {
      rewriteRendererTitle(renderer)
    }
    rewriteRendererTitle(node)
  })
}

function walk(node: any, visit: (node: any) => void) {
  if (!node || typeof node !== 'object') {
    return
  }

  visit(node)
  if (Array.isArray(node)) {
    node.forEach((item) => walk(item, visit))
    return
  }

  for (const key of Object.keys(node)) {
    walk(node[key], visit)
  }
}

function rewriteRendererTitle(renderer: any) {
  if (!renderer || typeof renderer !== 'object') {
    return
  }

  const originalTitle = getOriginalTitle(renderer)
  if (!originalTitle) {
    return
  }

  setTextNode(renderer.title, originalTitle)
  setTextNode(renderer.headline, originalTitle)
  setTextNode(renderer.metadata?.lockupMetadataViewModel?.title, originalTitle)
}

function getOriginalTitle(renderer: any): string {
  return [
    renderer.originalTitle,
    renderer.untranslatedTitle,
    renderer.untranslatedVideoTitle,
    renderer.title?.originalTitle,
    renderer.title?.untranslatedTitle,
    renderer.headline?.originalTitle,
    renderer.metadata?.lockupMetadataViewModel?.originalTitle,
    renderer.metadata?.lockupMetadataViewModel?.title?.originalTitle,
  ]
    .map(textFromNode)
    .find(Boolean) || ''
}

function setTextNode(node: any, text: string) {
  if (!node || typeof node !== 'object') {
    return
  }

  if (typeof node.simpleText === 'string') {
    node.simpleText = text
  }
  if (typeof node.content === 'string') {
    node.content = text
  }
  if (Array.isArray(node.runs) && node.runs.length) {
    node.runs.forEach((run: any, index: number) => {
      if (run && typeof run === 'object' && typeof run.text === 'string') {
        run.text = index === 0 ? text : ''
      }
    })
  }
}

interface SearchResponse {
  // 1st page
  contents?: {
    twoColumnSearchResultsRenderer?: {
      primaryContents: {
        sectionListRenderer?: {
          contents: SectionList[]
        }
      }
    }
    sectionListRenderer?: {
      contents: SectionList[]
    }
  }
  // 2nd page
  onResponseReceivedCommands?: {
    appendContinuationItemsAction?: {
      continuationItems?: SectionList[]
    }
  }[]
}

interface SectionList {
  itemSectionRenderer?: {
    contents: SectionListItem[]
  }
}

interface SectionListItem {
  videoWithContextRenderer?: {
    navigationEndpoint: {
      commandMetadata: {
        webCommandMetadata: {
          url: string
        }
      }
    }
  }
  gridShelfViewModel?: any
}
