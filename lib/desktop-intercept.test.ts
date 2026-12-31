import { expect, it, mock } from 'bun:test'

it('streams filtered get_watch player data through the Electron protocol handler', async () => {
  let handler!: (request: Request) => Promise<Response>
  let source!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller } })
  const upstream = new Response(body, { headers: {
    'content-type': 'application/json',
    'content-length': '9999',
    'content-encoding': 'gzip',
    'transfer-encoding': 'chunked',
  } })
  mock.module('electron', () => ({
    net: {},
    session: { fromPartition: () => ({
      setCertificateVerifyProc() {
        throw new Error('YouTube interception must use the default certificate verifier')
      },
      protocol: {
        isProtocolHandled: () => false,
        handle(_scheme: string, callback: typeof handler) { handler = callback },
      },
      fetch: async () => upstream,
    }) },
  }))
  try {
    const { interceptHttpRequest } = await import('../desktop/src/main/lib/intercept')
    interceptHttpRequest()
    // This must resolve before the upstream body is complete.
    const response = await handler(new Request('https://www.youtube.com/youtubei/v1/get_watch'))
    expect(response.headers.get('content-type')).toBe('application/json')
    for (const name of ['content-length', 'content-encoding', 'transfer-encoding']) {
      expect(response.headers.has(name)).toBe(false)
    }
    const reader = response.body!.getReader()
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    source.enqueue(encoder.encode('[{"playerResponse":{"adPlacements":[{}],"videoDetails":{"videoId":"first"}}},'))
    let early = ''
    while (!early.endsWith(',')) early += decoder.decode((await reader.read()).value)
    expect(JSON.parse(`${early.slice(0, -1)}]`)[0].playerResponse).toEqual({ videoDetails: { videoId: 'first' } })
    source.enqueue(encoder.encode('{"watchNextResponse":{"contents":[]}}]'))
    source.close()
    let rest = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      rest += decoder.decode(value)
    }
    expect(JSON.parse(early + rest)[1]).toEqual({ watchNextResponse: { contents: [] } })
  } finally {
    mock.restore()
  }
})

it('keeps interception off while any page is signing in', async () => {
  let handler: ((request: Request) => Promise<Response>) | undefined
  mock.module('electron', () => ({
    net: {},
    session: { fromPartition: () => ({
      protocol: {
        isProtocolHandled: () => !!handler,
        handle(_scheme: string, callback: typeof handler) { handler = callback },
        unhandle() { handler = undefined },
      },
      fetch: async () => new Response('', { status: 401 }),
    }) },
  }))
  try {
    const { trackInterception } = await import('../desktop/src/main/lib/intercept')
    const createPage = () => {
      const listeners: Record<string, (details?: any) => void> = {}
      const on = (name: string, fn: any) => { listeners[name] = fn }
      let current = 'https://www.youtube.com/'
      trackInterception({ on, once: on, getURL: () => current } as any)
      return {
        start: (url: string, details = {}) =>
          listeners['did-start-navigation']({ url, isMainFrame: true, isSameDocument: false, ...details }),
        redirect: (url: string) => listeners['will-redirect']({ url, isMainFrame: true, isSameDocument: false }),
        stop: (url = current) => { current = url; listeners['did-stop-loading']() },
        destroy: () => listeners.destroyed(),
      }
    }
    const page = createPage()
    const other = createPage()
    other.start('https://www.youtube.com/')
    expect(handler).toBeDefined()

    for (const url of [
      'https://accounts.google.com/ServiceLogin',
      'https://accounts.google.co.jp/accounts/SetSID',
      'https://accounts.youtube.com/accounts/SetSID',
      'https://www.youtube.com/signin?next=%2F',
    ]) {
      page.start(url)
      expect(handler).toBeUndefined()
      other.start('https://www.youtube.com/watch?v=abc')
      other.stop()
      expect(handler).toBeUndefined()
      page.redirect('https://www.youtube.com/')
      expect(handler).toBeDefined()
    }

    page.start('https://accounts.google.com/', { isMainFrame: false })
    expect(handler).toBeDefined()
    page.start('https://accounts.google.com/')
    page.stop()
    expect(handler).toBeDefined()

    const response = await handler!(new Request('https://www.youtube.com/account?a=1', { headers: { accept: 'text/html' } }))
    expect(await response.text()).toContain('location.replace("/signin?next=%2Faccount%3Fa%3D1")')

    const signIn = await handler!(new Request('https://www.youtube.com/signin', { headers: { accept: 'text/html' } }))
    expect(signIn.status).toBe(401)

    page.start('https://accounts.google.com/')
    page.destroy()
    expect(handler).toBeDefined()
  } finally {
    mock.restore()
  }
})
