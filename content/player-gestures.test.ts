import { describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { attachPlayerGestureListeners, isPlayerGesturesSupported } from './player-gestures'

function createTouchEvent(
  EventCtor: typeof Event,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  target: Element,
  touches: Array<{ clientX: number; clientY: number }>,
  changedTouches = touches,
) {
  const event = new EventCtor(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent
  Object.defineProperty(event, 'target', { value: target })
  Object.defineProperty(event, 'touches', { value: touches })
  Object.defineProperty(event, 'changedTouches', { value: changedTouches })
  return event
}

function setupDom(options: {
  url?: string
  fullscreen?: boolean
  hasFullscreenButton?: boolean
  extraHtml?: string
  innerHeight?: number
} = {}) {
  const {
    url = 'https://m.youtube.com/watch?v=abcdefghijk',
    fullscreen = false,
    hasFullscreenButton = true,
    extraHtml = '',
    innerHeight = 800,
  } = options

  const buttonHtml = hasFullscreenButton ? '<button class="fullscreen-icon">FS</button>' : ''
  const html = `
    <html>
      <body>
        <div id="player-container-id">
          <div id="player-control-container">${buttonHtml}</div>
          <div id="movie_player">
            <video></video>
            <div class="ytPlayerProgressBarHost"></div>
          </div>
          ${extraHtml}
        </div>
      </body>
    </html>
  `
  const { document, window } = parseHTML(html)
  const parsedUrl = new URL(url)
  Object.defineProperty(document, 'location', { value: parsedUrl, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })

  const playerContainer = document.getElementById('player-container-id')!
  let fsClicks = 0
  let requestFullscreenCalls = 0
  let exitFullscreenCalls = 0

  const fsButton = document.querySelector<HTMLButtonElement>('.fullscreen-icon')
  fsButton?.addEventListener('click', () => {
    fsClicks += 1
  })
  playerContainer.requestFullscreen = async () => {
    requestFullscreenCalls += 1
  }

  Object.defineProperty(document, 'fullscreenElement', {
    value: fullscreen ? playerContainer : null,
    configurable: true,
  })
  document.exitFullscreen = async () => {
    exitFullscreenCalls += 1
  }

  ;(window as unknown as Window).NouTubeFsIntent = 0
  const detach = attachPlayerGestureListeners(document, window as unknown as Window)

  return {
    document,
    window: window as unknown as Window,
    playerContainer,
    getFsClicks: () => fsClicks,
    getRequestFullscreenCalls: () => requestFullscreenCalls,
    getExitFullscreenCalls: () => exitFullscreenCalls,
    detach,
  }
}

function swipe(
  document: Document,
  target: Element,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const EventCtor = (document.defaultView as unknown as { Event: typeof Event }).Event
  const start = createTouchEvent(EventCtor, 'touchstart', target, [{ clientX: from.x, clientY: from.y }])
  target.dispatchEvent(start)
  const move = createTouchEvent(EventCtor, 'touchmove', target, [{ clientX: to.x, clientY: to.y }])
  target.dispatchEvent(move)
  const end = createTouchEvent(EventCtor, 'touchend', target, [], [{ clientX: to.x, clientY: to.y }])
  target.dispatchEvent(end)
  return { start, move, end }
}

describe('player gestures', () => {
  test('swiping up on the watch player marks an explicit fullscreen request', () => {
    const { document, window, getFsClicks, getRequestFullscreenCalls, detach } = setupDom()
    const video = document.querySelector('video')!

    const { move } = swipe(document, video, { x: 200, y: 300 }, { x: 205, y: 180 })

    expect(window.NouTubeFsIntent).toBeGreaterThan(0)
    // YouTube enters fullscreen itself; doing it here too toggles it twice.
    expect(move.defaultPrevented).toBe(false)
    expect(getFsClicks()).toBe(0)
    expect(getRequestFullscreenCalls()).toBe(0)
    detach()
  })

  test('ignores swipes below YouTube threshold, downward, or horizontal', () => {
    const { document, window, detach } = setupDom()
    const video = document.querySelector('video')!
    swipe(document, video, { x: 200, y: 300 }, { x: 200, y: 220 })
    swipe(document, video, { x: 200, y: 120 }, { x: 200, y: 300 })
    swipe(document, video, { x: 100, y: 300 }, { x: 300, y: 180 })
    expect(window.NouTubeFsIntent).toBeFalsy()
    detach()
  })

  test('ignores fullscreen, progress bars, buttons, bottom sheets, Shorts, lock, mini player, and Music', () => {
    const cases = [
      setupDom({ fullscreen: true }),
      setupDom({ url: 'https://m.youtube.com/shorts/abcdefghijk' }),
      setupDom({ url: 'https://music.youtube.com/watch?v=abcdefghijk' }),
      setupDom({ extraHtml: '<div id="_nou_lock_overlay"></div>' }),
    ]
    const mini = setupDom()
    mini.document.documentElement.classList.add('_nou_native_mini')
    cases.push(mini)
    for (const { document, window, detach } of cases) {
      swipe(document, document.querySelector('video')!, { x: 200, y: 300 }, { x: 200, y: 180 })
      expect(window.NouTubeFsIntent).toBeFalsy()
      detach()
    }

    const { document, window, detach } = setupDom({
      extraHtml: '<ytm-bottom-sheet-renderer><div class="sheet-body"></div></ytm-bottom-sheet-renderer>',
    })
    for (const selector of ['.ytPlayerProgressBarHost', '.fullscreen-icon', '.sheet-body']) {
      swipe(document, document.querySelector(selector)!, { x: 200, y: 300 }, { x: 200, y: 180 })
    }
    expect(window.NouTubeFsIntent).toBeFalsy()
    detach()
  })

  test('cancels on multi-touch or when the watch URL changes', () => {
    const { document, window, detach } = setupDom()
    const video = document.querySelector('video')!
    const EventCtor = (document.defaultView as unknown as { Event: typeof Event }).Event

    video.dispatchEvent(createTouchEvent(EventCtor, 'touchstart', video, [{ clientX: 200, clientY: 300 }]))
    video.dispatchEvent(
      createTouchEvent(EventCtor, 'touchstart', video, [
        { clientX: 200, clientY: 300 },
        { clientX: 240, clientY: 300 },
      ]),
    )
    video.dispatchEvent(createTouchEvent(EventCtor, 'touchend', video, [], [{ clientX: 200, clientY: 180 }]))
    expect(window.NouTubeFsIntent).toBeFalsy()

    video.dispatchEvent(createTouchEvent(EventCtor, 'touchstart', video, [{ clientX: 200, clientY: 300 }]))
    Object.defineProperty(document, 'location', {
      value: new URL('https://m.youtube.com/watch?v=anothervideo'),
      configurable: true,
    })
    video.dispatchEvent(createTouchEvent(EventCtor, 'touchend', video, [], [{ clientX: 200, clientY: 180 }]))
    expect(window.NouTubeFsIntent).toBeFalsy()
    detach()
  })

  test('clears the mark when YouTube does not enter fullscreen', async () => {
    const { document, window, detach } = setupDom()
    swipe(document, document.querySelector('video')!, { x: 200, y: 300 }, { x: 200, y: 180 })
    expect(window.NouTubeFsIntent).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 550))
    expect(window.NouTubeFsIntent).toBe(0)
    detach()
  })

  test('checks iOS fullscreenEnabled before isAndroid', () => {
    expect(
      isPlayerGesturesSupported(
        { NouTubeIOS: true, isAndroid: true } as unknown as Window,
        { fullscreenEnabled: false } as Document,
      ),
    ).toBe(false)
    expect(
      isPlayerGesturesSupported(
        { NouTubeIOS: true, isAndroid: true } as unknown as Window,
        { fullscreenEnabled: true } as Document,
      ),
    ).toBe(true)
    expect(
      isPlayerGesturesSupported(
        { isAndroid: true } as unknown as Window,
        { fullscreenEnabled: false } as Document,
      ),
    ).toBe(true)
  })
})
