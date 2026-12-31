import { describe, expect, it } from 'bun:test'
import { fileURLToPath } from 'node:url'

function run(mode: string) {
  const result = Bun.spawnSync([
    process.execPath, '--tsconfig-override', fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    fileURLToPath(new URL('../test/player-preferences.ts', import.meta.url)), mode,
  ])
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return JSON.parse(result.stdout.toString().trim().split('\n').at(-1)!) as {
    beforeResponse: { rates: number[]; qualities: string[] }
    rates: number[]; qualities: string[]; overlays: number; marker?: string
    bindings: number; saves: number; requests: number; resume?: number
    unmutes: number; notifications: number; playbackEnds: number; audioButtons: number; chatOpen: boolean
  }
}

describe('playback preferences with SponsorBlock enabled', () => {
  it('applies speed and quality before the request completes and tolerates a network failure', () => {
    const result = run('failure')
    expect(result.beforeResponse).toEqual({ rates: [1.5], qualities: ['hd720'] })
    expect(result.rates).toEqual([1.5])
    expect(result.qualities).toEqual(['hd720'])
    expect(result.overlays).toBe(0)
  })

  it('still renders sponsor segments when the request succeeds', () => {
    const result = run('success')
    expect(result.beforeResponse).toEqual({ rates: [1.5], qualities: ['hd720'] })
    expect(result.overlays).toBe(1)
  })

  it('does not render a late response after the player has been removed', () => {
    expect(run('stale').overlays).toBe(0)
  })

  it('sets up a replacement player once even when the video ID is unchanged', () => {
    const result = run('replacement')
    expect(result.bindings).toBe(2)
    expect(result.requests).toBe(2)
    expect(result.rates).toEqual([1.5, 1.5])
    expect(result.qualities).toEqual(['hd720', 'hd720'])
    expect(result.saves).toBe(1)
    expect(result.resume).toBe(55)
    expect(result.unmutes).toBe(1)
    expect(result.notifications).toBe(1)
    expect(result.audioButtons).toBe(1)
    expect(result.chatOpen).toBe(true)
    expect(result.overlays).toBe(1)
    expect(result.marker).toBe('100px') // 30s into a 120s video on a 400px bar
  })

  it('paints cached segments on a paused replacement without refetching or saving zero', () => {
    const result = run('cached')
    expect(result.requests).toBe(1)
    expect(result.marker).toBe('50px')
    expect(result.resume).toBe(55)
    expect(result.saves).toBe(1)
    expect(result.rates).toEqual([1.5, 1.5])
  })

  it('does not report playback end from a timeupdate on an already ended replacement', () => {
    const result = run('ended-progress')
    expect(result.playbackEnds).toBe(0)
    expect(result.resume).toBe(55)
  })

  it('does not recreate a cleared resume point on a timeupdate after the replacement ends', () => {
    const result = run('ended')
    expect(result.playbackEnds).toBe(1)
    expect(result.resume).toBeUndefined()
    expect(result.saves).toBe(1)
  })

  it('cancels the last pending progress save when the replacement ends', () => {
    const result = run('pending-end')
    expect(result.playbackEnds).toBe(1)
    expect(result.resume).toBeUndefined()
    expect(result.saves).toBe(2)
  })

  it('initializes a mobile replacement from progress alone without saving zero', () => {
    const result = run('progress')
    expect(result.rates).toEqual([1.5, 1.5])
    expect(result.marker).toBe('50px')
    expect(result.requests).toBe(1)
    expect(result.resume).toBe(55)
  })
})
