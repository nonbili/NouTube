import { afterEach, expect, it } from 'bun:test'
import { watchAdWait } from '../content/ad-wait'

const keys = ['document', 'location'] as const
const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key))
afterEach(() => keys.forEach((key, i) => {
  if (saved[i]) Object.defineProperty(globalThis, key, saved[i]!)
  else delete (globalThis as any)[key]
}))

const WAIT = [35, 3, 0x20, 0xa0, 0x1f]
const MEDIA = [20, 2, 8, 1]
const REDIRECT = [43, 2, 8, 1]
let plays = 0

function page(videoId: string) {
  const loads: any[] = []
  const state = {
    // The player takes a moment to move on to the playback it was asked for.
    slow: false,
    videoId,
    playerState: 3,
    cpn: `cpn${plays++}`,
  }
  const player = {
    getVideoData: () => ({ video_id: state.videoId, cpn: state.cpn }),
    getPlayerState: () => state.playerState,
    getCurrentTime: () => 3,
    loadVideoById: (args: any) => {
      loads.push(args)
      if (!state.slow) state.cpn = `cpn${plays++}`
    },
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: () => player } })
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { href: `https://m.youtube.com/watch?v=${videoId}` },
  })
  // Makes a media request; the function returned delivers the reply to it and
  // tells whether it went by unwatched.
  const request = (cpn = state.cpn) => {
    const watch = watchAdWait(new URL(`https://media.example/videoplayback?cpn=${cpn}`))
    return async (...chunks: number[][]) => {
      const source = new Response(new ReadableStream({
        start(controller) {
          chunks.forEach((chunk) => controller.enqueue(new Uint8Array(chunk)))
          controller.close()
        },
      }))
      const result = watch ? watch(source) : source
      expect([...new Uint8Array(await result.arrayBuffer())]).toEqual(chunks.flat())
      await new Promise((resolve) => setTimeout(resolve, 5))
      return result === source
    }
  }
  const receive = (...chunks: number[][]) => request()(...chunks)
  return { loads, state, request, receive }
}

it('loads a held back video again from the same position, a limited number of times', async () => {
  const { loads, receive } = page('held')
  await receive(WAIT)
  expect(loads).toEqual([{ videoId: 'held', startSeconds: 3 }])
  await receive(WAIT)
  expect(await receive(WAIT)).toBe(true)
  expect(loads).toHaveLength(2)
})

it('leaves a video alone once it has media', async () => {
  const { loads, receive } = page('started')
  expect(await receive(MEDIA)).toBe(false)
  expect(await receive(WAIT)).toBe(true)
  expect(loads).toEqual([])
})

it('does not restart a video that is not starting, or one the page has moved on from', async () => {
  // Ended, playing, paused and cued.
  for (const playerState of [0, 1, 2, 5]) {
    const { loads, state, receive } = page(`state${playerState}`)
    state.playerState = playerState
    await receive(WAIT)
    expect(loads).toEqual([])
  }

  const left = page('left')
  left.state.videoId = 'other'
  expect(await left.receive(WAIT)).toBe(true)
  expect(left.loads).toEqual([])
})

it('judges the whole reply, however it is split', async () => {
  const split = page('split')
  await split.receive(WAIT.slice(0, 2), WAIT.slice(2))
  expect(split.loads).toHaveLength(1)

  const mixed = page('mixed')
  await mixed.receive(WAIT, MEDIA)
  await mixed.receive(WAIT)
  expect(mixed.loads).toEqual([])

  const large = page('large')
  await large.receive(WAIT, new Array(4000).fill(0))
  await large.receive(WAIT)
  expect(large.loads).toEqual([])
})

it('ignores replies to requests of an earlier session', async () => {
  const { loads, request } = page('twice')
  const [first, second, late] = [request(), request(), request()]
  await Promise.all([first(WAIT), second(WAIT)])
  expect(loads).toHaveLength(1)
  await late(MEDIA)
  await request()(WAIT)
  expect(loads).toHaveLength(2)

  const before = page('before').request()
  const after = page('after')
  const next = after.request()
  await before(WAIT)
  expect(after.loads).toEqual([])
  await next(WAIT)
  expect(after.loads).toHaveLength(1)
})

it('does not bring back a video the user left while its request was out', async () => {
  const { loads, request } = page('gone')
  const reply = request()
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://m.youtube.com/' } })
  await reply(WAIT)
  expect(loads).toEqual([])
})

it('watches the same video afresh when it is opened again', async () => {
  const first = page('again')
  await first.receive(MEDIA)
  const second = page('again')
  for (let i = 0; i < 3; i++) await second.receive(WAIT)
  expect(second.loads).toHaveLength(2)
})

it('keeps watching after a reply with neither media nor a wait', async () => {
  const { loads, receive } = page('redirected')
  await receive(REDIRECT)
  await receive(WAIT)
  expect(loads).toHaveLength(1)
})

it('ignores media loaded ahead for another playback', async () => {
  const { loads, state, request } = page('current')
  expect(await request('ahead')(MEDIA)).toBe(true)
  expect(await request('ahead')(WAIT)).toBe(true)
  expect(loads).toEqual([])
  await request(state.cpn)(WAIT)
  expect(loads).toHaveLength(1)
})

it('keeps count of the retries while the player is slow to move on', async () => {
  const { loads, state, receive } = page('slow')
  state.slow = true
  for (let i = 1; i <= 3; i++) {
    await receive(WAIT)
    await receive(WAIT)
    state.cpn = `slow${i}`
  }
  expect(loads).toHaveLength(2)
})
