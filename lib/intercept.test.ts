import { describe, expect, it } from 'bun:test'
import { normalizeBlocklist } from './blocklist'
import {
  filterPlayerResponse,
  transformBrowseResponse,
  transformGetWatchResponse,
  transformPlayerResponse,
  transformReelResponse,
  transformSearchResponse,
} from './intercept'

describe('intercept blocklist filtering', () => {
  const blocklist = normalizeBlocklist({
    channels: [{ id: 'channel', value: 'channel1', enabled: true, createdAt: 1 }],
    keywords: [{ id: 'keyword', value: 'spoiler', enabled: true, createdAt: 1 }],
  })

  it('removes search items by channel and keyword', () => {
    const response = {
      contents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Normal video' }] },
                      shortBylineText: { runs: [{ text: 'Channel1' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/watch?v=1' } } },
                    },
                  },
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Spoiler explained' }] },
                      shortBylineText: { runs: [{ text: 'Other channel' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/watch?v=2' } } },
                    },
                  },
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Keep me' }] },
                      shortBylineText: { runs: [{ text: 'Other channel' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/watch?v=3' } } },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(transformSearchResponse(JSON.stringify(response), blocklist))
    const items = transformed.contents.sectionListRenderer.contents[0].itemSectionRenderer.contents

    expect(items).toHaveLength(1)
    expect(items[0].videoWithContextRenderer.title.runs[0].text).toBe('Keep me')
  })

  it('keeps shorts in search when only blocklist filtering is requested', () => {
    const response = {
      contents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Keep short' }] },
                      shortBylineText: { runs: [{ text: 'Other channel' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/1' } } },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(transformSearchResponse(JSON.stringify(response), blocklist, { hideShorts: false }))
    const items = transformed.contents.sectionListRenderer.contents[0].itemSectionRenderer.contents

    expect(items).toHaveLength(1)
  })

  it('removes matching shorts even when generic shorts filtering is off', () => {
    const response = {
      contents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Spoiler short' }] },
                      shortBylineText: { runs: [{ text: 'Other channel' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/1' } } },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(transformSearchResponse(JSON.stringify(response), blocklist, { hideShorts: false }))
    const items = transformed.contents.sectionListRenderer.contents[0].itemSectionRenderer.contents

    expect(items).toHaveLength(0)
  })

  it('removes browse rich grid items by channel and keyword', () => {
    const response = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  richGridRenderer: {
                    contents: [
                      {
                        richItemRenderer: {
                          content: {
                            videoRenderer: {
                              title: { runs: [{ text: 'Normal video' }] },
                              ownerText: { runs: [{ text: 'Channel1' }] },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            videoRenderer: {
                              title: { runs: [{ text: 'Spoiler video' }] },
                              ownerText: { runs: [{ text: 'Other channel' }] },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            videoRenderer: {
                              title: { runs: [{ text: 'Keep me' }] },
                              ownerText: { runs: [{ text: 'Other channel' }] },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(transformBrowseResponse(JSON.stringify(response), blocklist))
    const items = transformed.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents

    expect(items).toHaveLength(1)
    expect(items[0].richItemRenderer.content.videoRenderer.title.runs[0].text).toBe('Keep me')
  })

  it('removes lockupViewModel items in browse by channel name, URL, or ID', () => {
    const response = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  richGridRenderer: {
                    contents: [
                      {
                        richItemRenderer: {
                          content: {
                            lockupViewModel: {
                              contentMetadata: {
                                runs: [
                                  {
                                    text: 'BBC Music',
                                    navigationEndpoint: {
                                      browseEndpoint: {
                                        browseId: 'UC_bbc',
                                        canonicalBaseUrl: '/@bbcmusic',
                                      },
                                    },
                                  },
                                  { text: ' • ' },
                                  { text: '1M views' },
                                ],
                              },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            lockupViewModel: {
                              contentMetadata: {
                                runs: [
                                  {
                                    text: 'Keep me',
                                    navigationEndpoint: {
                                      browseEndpoint: {
                                        browseId: 'UC_keep',
                                        canonicalBaseUrl: '/@keep',
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    }

    // Test channel name blocking
    const blocklistByName = normalizeBlocklist({
      channels: [{ id: '1', value: 'BBC Music', enabled: true, createdAt: 1 }],
      keywords: [],
    })
    const transformedName = JSON.parse(transformBrowseResponse(JSON.stringify(response), blocklistByName))
    const itemsName = transformedName.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents
    expect(itemsName).toHaveLength(1)
    expect(itemsName[0].richItemRenderer.content.lockupViewModel.contentMetadata.runs[0].text).toBe('Keep me')

    // Test channel handle/URL blocking
    const blocklistByUrl = normalizeBlocklist({
      channels: [{ id: '1', value: '@bbcmusic', enabled: true, createdAt: 1 }],
      keywords: [],
    })
    const transformedUrl = JSON.parse(transformBrowseResponse(JSON.stringify(response), blocklistByUrl))
    const itemsUrl = transformedUrl.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents
    expect(itemsUrl).toHaveLength(1)
    expect(itemsUrl[0].richItemRenderer.content.lockupViewModel.contentMetadata.runs[0].text).toBe('Keep me')

    // Test channel ID blocking
    const blocklistById = normalizeBlocklist({
      channels: [{ id: '1', value: 'UC_bbc', enabled: true, createdAt: 1 }],
      keywords: [],
    })
    const transformedId = JSON.parse(transformBrowseResponse(JSON.stringify(response), blocklistById))
    const itemsId = transformedId.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents
    expect(itemsId).toHaveLength(1)
    expect(itemsId[0].richItemRenderer.content.lockupViewModel.contentMetadata.runs[0].text).toBe('Keep me')
  })

  it('removes community posts and polls by their author, not by channels they mention', () => {
    const author = (name: string, handle: string, id: string) => {
      const browseEndpoint = { browseId: id, canonicalBaseUrl: `/@${handle}` }
      return {
        authorText: { runs: [{ text: name, navigationEndpoint: { browseEndpoint } }] },
        authorEndpoint: { browseEndpoint },
      }
    }
    const post = (renderer: any) => ({
      richItemRenderer: { content: { backstagePostThreadRenderer: { post: renderer } } },
    })
    const response = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [{
            tabRenderer: {
              content: {
                richGridRenderer: {
                  contents: [
                    post({
                      backstagePostRenderer: {
                        ...author('SamShorts', 'samshorts90', 'UC_sam'),
                        contentText: { runs: [{ text: 'Next Prime Minister?' }] },
                        backstageAttachment: { pollRenderer: { choices: [] } },
                      },
                    }),
                    post({
                      sharedPostRenderer: {
                        displayName: { runs: [{ text: 'Reposter' }] },
                        endpoint: { browseEndpoint: { browseId: 'UC_re', canonicalBaseUrl: '/@reposter' } },
                        originalPost: {
                          backstagePostRenderer: { ...author('SamShorts', 'samshorts90', 'UC_sam') },
                        },
                      },
                    }),
                    post({
                      backstagePostRenderer: {
                        ...author('Other', 'other', 'UC_other'),
                        contentText: {
                          runs: [
                            { text: 'Thanks ' },
                            {
                              text: '@samshorts90',
                              navigationEndpoint: { browseEndpoint: { browseId: 'UC_sam', canonicalBaseUrl: '/@samshorts90' } },
                            },
                          ],
                        },
                      },
                    }),
                  ],
                },
              },
            },
          }],
        },
      },
    }

    const blocklistByHandle = normalizeBlocklist({
      channels: [{ id: '1', value: 'samshorts90', enabled: true, createdAt: 1 }],
      keywords: [],
    })
    const transformed = JSON.parse(transformBrowseResponse(JSON.stringify(response), blocklistByHandle))
    const items = transformed.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents

    expect(items).toHaveLength(1)
    expect(items[0].richItemRenderer.content.backstagePostThreadRenderer.post.backstagePostRenderer.authorText.runs[0].text)
      .toBe('Other')
  })
})

describe('intercept original title rewriting', () => {
  it('rewrites player display metadata from videoDetails title when enabled', () => {
    const response = {
      videoDetails: {
        title: 'Original title',
      },
      microformat: {
        playerMicroformatRenderer: {
          title: { simpleText: 'Translated title' },
        },
      },
    }

    const transformed = JSON.parse(
      transformPlayerResponse(JSON.stringify(response), undefined, { showOriginalVideoTitle: true }),
    )

    expect(transformed.videoDetails.title).toBe('Original title')
    expect(transformed.microformat.playerMicroformatRenderer.title.simpleText).toBe('Original title')
  })

  it('leaves player display metadata translated when disabled', () => {
    const response = {
      videoDetails: {
        title: 'Original title',
      },
      microformat: {
        playerMicroformatRenderer: {
          title: { simpleText: 'Translated title' },
        },
      },
    }

    const transformed = JSON.parse(transformPlayerResponse(JSON.stringify(response)))

    expect(transformed.microformat.playerMicroformatRenderer.title.simpleText).toBe('Translated title')
  })

  it('rewrites wrapped get_watch player metadata when enabled', () => {
    const response = [
      {
        playerResponse: {
          videoDetails: {
            title: 'Original title',
          },
          microformat: {
            playerMicroformatRenderer: {
              title: { simpleText: 'Translated title' },
            },
          },
        },
      },
    ]

    const transformed = JSON.parse(transformGetWatchResponse(JSON.stringify(response), { showOriginalVideoTitle: true }))

    expect(transformed[0].playerResponse.microformat.playerMicroformatRenderer.title.simpleText).toBe('Original title')
  })

  it('rewrites browse renderer titles only when an original title field exists', () => {
    const response = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  richGridRenderer: {
                    contents: [
                      {
                        richItemRenderer: {
                          content: {
                            videoRenderer: {
                              title: { runs: [{ text: 'Translated title' }] },
                              originalTitle: { simpleText: 'Original title' },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            videoRenderer: {
                              title: { runs: [{ text: 'Still translated' }] },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(
      transformBrowseResponse(JSON.stringify(response), undefined, { showOriginalVideoTitle: true }),
    )
    const items = transformed.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents

    expect(items[0].richItemRenderer.content.videoRenderer.title.runs[0].text).toBe('Original title')
    expect(items[1].richItemRenderer.content.videoRenderer.title.runs[0].text).toBe('Still translated')
  })

  it('rewrites search renderer titles while preserving shorts visibility option', () => {
    const response = {
      contents: {
        sectionListRenderer: {
          contents: [
            {
              itemSectionRenderer: {
                contents: [
                  {
                    videoWithContextRenderer: {
                      title: { runs: [{ text: 'Translated short' }] },
                      originalTitle: { runs: [{ text: 'Original short' }] },
                      shortBylineText: { runs: [{ text: 'Other channel' }] },
                      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/1' } } },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    }

    const transformed = JSON.parse(
      transformSearchResponse(JSON.stringify(response), undefined, {
        hideShorts: false,
        showOriginalVideoTitle: true,
      }),
    )
    const items = transformed.contents.sectionListRenderer.contents[0].itemSectionRenderer.contents

    expect(items).toHaveLength(1)
    expect(items[0].videoWithContextRenderer.title.runs[0].text).toBe('Original short')
  })
})

describe('intercept ad blocking', () => {
  it('filters Shorts across feed sections and continuations only when requested', () => {
    const ordinary = { videoWithContextRenderer: { navigationEndpoint: {
      commandMetadata: { webCommandMetadata: { url: '/watch?v=normal' } },
    }, menu: { url: '/shorts/not-the-card' } } }
    const shorts = { richItemRenderer: { content: { shortsLockupViewModel: { entityId: 'short' } } } }
    const compact = { compactVideoRenderer: { navigationEndpoint: { commandMetadata: {
      webCommandMetadata: { url: '/shorts/compact' },
    } } } }
    const grid = { gridVideoRenderer: { navigationEndpoint: { reelWatchEndpoint: { videoId: 'grid' } } } }
    const response = { contents: [ordinary, shorts, { richSectionRenderer: { content: {
      gridShelfViewModel: { contents: [{ shortsLockupViewModel: {} }] },
    } } }], onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [
      { videoWithContextRenderer: { navigationEndpoint: { commandMetadata: {
        webCommandMetadata: { url: '/shorts/abc' },
      } } } }, ordinary, compact, grid,
    ] } }] }
    const hidden = JSON.parse(transformBrowseResponse(JSON.stringify(response), undefined, { hideShorts: true }))
    expect(hidden.contents).toEqual([ordinary])
    expect(hidden.onResponseReceivedActions[0].appendContinuationItemsAction.continuationItems).toEqual([ordinary])
    const shown = JSON.parse(transformBrowseResponse(JSON.stringify(response), undefined, { hideShorts: false }))
    expect(shown.contents).toHaveLength(3)
    expect(shown.onResponseReceivedActions[0].appendContinuationItemsAction.continuationItems).toHaveLength(4)
  })

  const feed = () => ({
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                richGridRenderer: {
                  contents: [
                    { richItemRenderer: { content: { adSlotRenderer: { adLayoutMetadata: {} } } } },
                    {
                      richItemRenderer: {
                        content: { videoRenderer: { title: { runs: [{ text: 'Keep me' }] } } },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  })

  const feedItems = (text: string) =>
    JSON.parse(text).contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents

  it('drops ad items and player ad keys by default', () => {
    expect(feedItems(transformBrowseResponse(JSON.stringify(feed())))).toHaveLength(1)

    const player = { adPlacements: [{}], playerAds: [{}], videoDetails: { title: 'A' } }
    const transformed = JSON.parse(transformPlayerResponse(JSON.stringify(player)))
    expect(transformed.adPlacements).toBeUndefined()
    expect(transformed.playerAds).toBeUndefined()
  })

  it('keeps ads when ad blocking is off', () => {
    const items = feedItems(transformBrowseResponse(JSON.stringify(feed()), undefined, { blockAds: false }))
    expect(items).toHaveLength(2)
    expect(items[0].richItemRenderer.content.adSlotRenderer).toBeDefined()

    const player = { adPlacements: [{}], playerAds: [{}], videoDetails: { title: 'A' } }
    const transformed = JSON.parse(transformPlayerResponse(JSON.stringify(player), undefined, { blockAds: false }))
    expect(transformed.adPlacements).toHaveLength(1)
    expect(transformed.playerAds).toHaveLength(1)
  })

  // The watch page embeds its first player response as an object rather than
  // fetching it, so it is filtered in place.
  it('strips the ads from an embedded player response in place', () => {
    const player: Record<string, unknown> = {
      adPlacements: [{}],
      adSlots: [{}],
      playerAds: [{}],
      adBreakHeartbeatParams: 'x',
      videoDetails: { title: 'A' },
    }
    expect(filterPlayerResponse(player)).toBe(player)
    expect(player).toEqual({ videoDetails: { title: 'A' } })

    const kept = { adPlacements: [{}], videoDetails: { title: 'A' } }
    filterPlayerResponse(kept, { blockAds: false })
    expect(kept.adPlacements).toHaveLength(1)
  })

  const reelSequence = () => ({
    entries: [
      { command: { reelWatchEndpoint: { videoId: 'short1' } } },
      { command: { reelWatchEndpoint: { videoId: 'ad1', adClientParams: { isAd: true } } } },
      { command: { reelWatchEndpoint: { videoId: 'short2', adClientParams: { isAd: false } } } },
    ],
  })

  const reelIds = (text: string, root = JSON.parse(text)) =>
    root.entries.map((entry: any) => entry.command.reelWatchEndpoint.videoId)

  it('drops ad entries from the shorts feed', () => {
    expect(reelIds(transformReelResponse(JSON.stringify(reelSequence())))).toEqual(['short1', 'short2'])

    const wrapped = transformReelResponse(JSON.stringify({ reelWatchSequenceResponse: reelSequence() }))
    expect(reelIds(wrapped, JSON.parse(wrapped).reelWatchSequenceResponse)).toEqual(['short1', 'short2'])

    const item = { playerResponse: { adPlacements: [{}], adSlots: [{}], videoDetails: { title: 'A' } } }
    const transformed = JSON.parse(transformReelResponse(JSON.stringify(item)))
    expect(transformed.playerResponse.adPlacements).toBeUndefined()
    expect(transformed.playerResponse.adSlots).toBeUndefined()
    expect(transformed.playerResponse.videoDetails.title).toBe('A')
  })

  it('keeps shorts feed ads when ad blocking is off', () => {
    const text = transformReelResponse(JSON.stringify(reelSequence()), undefined, { blockAds: false })
    expect(reelIds(text)).toEqual(['short1', 'ad1', 'short2'])
  })

  it('still applies the blocklist when ad blocking is off', () => {
    const blocked = normalizeBlocklist({
      channels: [],
      keywords: [{ id: 'keyword', value: 'keep me', enabled: true, createdAt: 1 }],
    })
    const items = feedItems(transformBrowseResponse(JSON.stringify(feed()), blocked, { blockAds: false }))
    expect(items).toHaveLength(1)
    expect(items[0].richItemRenderer.content.adSlotRenderer).toBeDefined()
  })
})
