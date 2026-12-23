import { describe, expect, it } from 'bun:test'
import { getUserAgent, resolveUserAgent } from './useragent'

describe('getUserAgent', () => {
  it('claims the version of the Android WebView', () => {
    expect(getUserAgent('android', false, 148)).toBe(
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36',
    )
    expect(getUserAgent('android', true, 148)).toBe(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
    )
  })

  it('falls back to a fixed version when the WebView version is unknown', () => {
    expect(getUserAgent('android', false, null)).toMatch(/ Chrome\/\d+\.0\.0\.0 Mobile /)
  })

  it('ignores the WebView version on other platforms', () => {
    expect(getUserAgent('linux', false, 148)).toBe(getUserAgent('linux', false, null))
    expect(getUserAgent('ios', false, 148)).not.toContain('Chrome/')
  })

  it('leaves a custom user agent alone', () => {
    expect(resolveUserAgent('android', ' Custom Chrome/120.0.0.0 ')).toBe('Custom Chrome/120.0.0.0')
  })
})
