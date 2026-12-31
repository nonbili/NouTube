import { describe, expect, test } from 'bun:test'
import { clampZoom, getFillScale, getSnapScale, zoomAround } from './fullscreen-zoom'

// A 16:9 video pillarboxed on a 2:1 landscape screen.
const viewport = { x: 0, y: 0, width: 800, height: 400 }
const video = { x: 44.5, y: 0, width: 711, height: 400 }

describe('fullscreen zoom', () => {
  test('fill scale covers the longer side', () => {
    expect(getFillScale(video, viewport)).toBeCloseTo(800 / 711)
    expect(getFillScale(viewport, viewport)).toBe(1)
  })

  test('keeps the pinched point under the fingers', () => {
    const point = { x: 300, y: 100 }
    const zoom = zoomAround({ scale: 1, x: 0, y: 0 }, 2, point, point, video)
    // Same fraction of the video before and after.
    expect((point.x - video.x - zoom.x) / (video.width * 2)).toBeCloseTo((point.x - video.x) / video.width)
    expect((point.y - video.y - zoom.y) / (video.height * 2)).toBeCloseTo((point.y - video.y) / video.height)
  })

  test('never exposes an edge once larger than the screen', () => {
    const right = clampZoom({ scale: 2, x: 9999, y: 9999 }, video, viewport)
    expect(video.x + right.x).toBe(0)
    expect(video.y + right.y).toBe(0)
    const left = clampZoom({ scale: 2, x: -9999, y: -9999 }, video, viewport)
    expect(video.x + left.x + video.width * 2).toBeCloseTo(viewport.width)
    expect(video.y + left.y + video.height * 2).toBeCloseTo(viewport.height)
  })

  test('centres an axis that still fits the screen', () => {
    const zoom = clampZoom({ scale: 1.05, x: 200, y: 0 }, video, viewport)
    expect(video.x + zoom.x + (video.width * 1.05) / 2).toBeCloseTo(viewport.width / 2)
  })

  test('limits the scale and restores the original layout at 1', () => {
    expect(clampZoom({ scale: 0.4, x: 50, y: 50 }, video, viewport)).toEqual({ scale: 1, x: 0, y: 0 })
    expect(clampZoom({ scale: 40, x: 0, y: 0 }, video, viewport).scale).toBe(5)
  })

  test('snaps to the fitted and filled sizes only when close', () => {
    expect(getSnapScale(1.05, 1.25)).toBe(1)
    expect(getSnapScale(1.2, 1.25)).toBe(1.25)
    expect(getSnapScale(1.3, 1.25)).toBe(1.25)
    expect(getSnapScale(2, 1.25)).toBe(2)
    // Already filling the screen: small zooms fall back to 1.
    expect(getSnapScale(1.05, 1)).toBe(1)
  })

  test('can reach both sizes when they are close together', () => {
    expect(getSnapScale(1, 1.07)).toBe(1)
    expect(getSnapScale(1.02, 1.07)).toBe(1)
    expect(getSnapScale(1.06, 1.07)).toBe(1.07)
  })
})
