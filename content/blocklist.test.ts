import { describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { normalizeBlocklist } from '../lib/blocklist'
import { itemMatches } from './blocklist-match'

const blocklist = normalizeBlocklist({
  channels: [{ id: '1', value: 'samshorts90', enabled: true, createdAt: 1 }],
  keywords: [{ id: '2', value: 'minister', enabled: true, createdAt: 1 }],
})

const matches = (html: string) => {
  const { document } = parseHTML(`<!doctype html><html><body>${html.trim()}</body></html>`)
  return itemMatches(document.body.firstElementChild!, blocklist)
}

describe('DOM blocklist for community posts', () => {
  test('hides posts and reposts by a blocked author', () => {
    expect(matches(`<ytm-backstage-post-thread-renderer><ytm-backstage-post-renderer>
      <a href="/@samshorts90">SamShorts</a><p>Next Prime Minister?</p>
    </ytm-backstage-post-renderer></ytm-backstage-post-thread-renderer>`)).toBe(true)
    expect(matches(`<ytd-rich-item-renderer><ytd-shared-post-renderer>
      <a href="/@reposter">Reposter</a>
      <ytd-backstage-post-renderer><a href="/@samshorts90">SamShorts</a></ytd-backstage-post-renderer>
    </ytd-shared-post-renderer></ytd-rich-item-renderer>`)).toBe(true)
  })

  test('reads the author name past a textless avatar link', () => {
    const byName = normalizeBlocklist({
      channels: [{ id: '1', value: 'SamShorts', enabled: true, createdAt: 1 }],
      keywords: [],
    })
    const { document } = parseHTML(`<!doctype html><html><body><ytm-backstage-post-renderer>
      <a href="/@samshorts90"><img></a><a href="/@samshorts90">SamShorts</a><p>Poll</p>
    </ytm-backstage-post-renderer></body></html>`)
    expect(itemMatches(document.body.firstElementChild!, byName)).toBe(true)
  })

  test('keeps posts that only mention a blocked channel or contain a keyword', () => {
    expect(matches(`<ytm-post-renderer>
      <a href="/@other">Other</a><p>Prime Minister poll, thanks <a href="/@samshorts90">@samshorts90</a></p>
    </ytm-post-renderer>`)).toBe(false)
  })
})
