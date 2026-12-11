// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostContext, LoggerLike, PeerScope, WebRouteLike } from '../../src/host/dsh.ts'
import { PageRegistry } from '../../src/host/page-registry.ts'
import { createRateLimiter } from '../../src/host/rate-limit.ts'
import { createAckHandler } from '../../src/host/routes/ack.ts'
import { createEventsHandler } from '../../src/host/routes/events.ts'
import { type RouteHandlers, registerRoutes } from '../../src/host/routes/index.ts'
import { createPageReportHandler } from '../../src/host/routes/pages.ts'
import { createStatusHandler } from '../../src/host/routes/status.ts'
import { createSwHandler } from '../../src/host/routes/sw.ts'
import { createUninstallWindowsHandler } from '../../src/host/routes/uninstall.ts'
import { SseHub } from '../../src/host/sse-channel.ts'
import type { StatusSnapshot } from '../../src/shared/contract.ts'
import { asPageId } from '../../src/shared/ids.ts'
import { PLUGIN_VERSION } from '../../src/shared/version.ts'

const silentLogger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

interface World {
  readonly base: string
  readonly registry: PageRegistry
  readonly hub: SseHub
  readonly onAck: ReturnType<typeof vi.fn>
  close(): Promise<void>
}

class FakeWebServer {
  private routes: WebRouteLike[] = []
  origin = 'http://127.0.0.1'

  register(route: WebRouteLike): () => void {
    this.routes.push(route)
    return () => {
      this.routes = this.routes.filter((candidate) => candidate !== route)
    }
  }

  getOrigin(): string {
    return this.origin
  }

  match(pathname: string): WebRouteLike | undefined {
    const exact = this.routes.find((route) => route.kind === 'exact' && route.path === pathname)
    if (exact !== undefined) return exact
    let best: WebRouteLike | undefined
    for (const route of this.routes) {
      if (route.kind !== 'prefix') continue
      if (pathname !== route.path && !pathname.startsWith(`${route.path}/`)) continue
      if (best === undefined || route.path.length > best.path.length) best = route
    }
    return best
  }
}

function cookieValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie
  if (raw === undefined) return undefined
  for (const part of raw.split(';')) {
    const [key, value] = part.trim().split('=')
    if (key === name) return value
  }
  return undefined
}

async function createWorld(): Promise<World> {
  const now = 1_767_225_600_000
  const webServer = new FakeWebServer()
  const registry = new PageRegistry({ now: () => now })
  const hub = new SseHub({ now: () => now, pingMs: 60_000 })
  const onAck = vi.fn()
  const disposers: (() => void)[] = []

  const snapshot: StatusSnapshot = {
    version: PLUGIN_VERSION,
    dsh: '0.2.2-rc.5',
    runtime: 'web',
    startedAtMs: now,
    pages: [],
    native: { backend: 'none', available: false, click: 'unsupported', reason: null },
    counters: { deliveries: 0, browser: 0, native: 0, clicks: 0, dropped: 0 },
    sseDropped: 0,
    selfCheck: { ok: true, checks: [] },
    entryUrl: false,
    recentClicks: [],
  }

  const handlers: RouteHandlers = {
    status: createStatusHandler(() => snapshot),
    sw: createSwHandler(
      async () => ({
        body: new TextEncoder().encode('self.addEventListener("install", () => {})'),
        etag: '"test-etag"',
      }),
      silentLogger,
    ),
    events: createEventsHandler(registry, hub),
    'pages-report': createPageReportHandler({
      registry,
      limiter: createRateLimiter({ windowMs: 60_000, limit: 120 }),
      now: () => now,
      logger: silentLogger,
    }),
    ack: createAckHandler({
      limiter: createRateLimiter({ windowMs: 60_000, limit: 120 }),
      now: () => now,
      logger: silentLogger,
      onAck,
    }),
    'uninstall-windows': createUninstallWindowsHandler({ unregister: async () => true }),
  }

  const ctx: HostContext = {
    webServer,
    logger: silentLogger,
    effect: (execute) => {
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => undefined
    },
    on: () => () => undefined,
    get: () => undefined,
  }
  registerRoutes(ctx, { handlers, logger: silentLogger })

  const server = createServer((req, res) => {
    const url = new URL(String(req.url), 'http://placeholder.invalid')
    const route = webServer.match(url.pathname)
    if (route === undefined) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    const cookies = cookieValue(req, 'dsh-test') === '1'
    const role = cookieValue(req, 'role') ?? 'owner'
    if (route.auth === 'deny') {
      res.statusCode = 403
      res.end('forbidden')
      return
    }
    if (route.auth === 'required' && !cookies) {
      res.statusCode = 401
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end('unauthorized')
      return
    }
    const peer: PeerScope | undefined = cookies
      ? { id: 'peer-1', principal: { kind: role } }
      : undefined
    void Promise.resolve(route.handler(req, res, peer)).catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end('handler failed')
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  webServer.origin = `http://127.0.0.1:${port}`

  return {
    base: webServer.origin,
    registry,
    hub,
    onAck,
    close: async () => {
      hub.closeAll('shutdown')
      for (const dispose of disposers) dispose()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)))
        server.closeAllConnections()
      })
    },
  }
}

const worlds: World[] = []

async function world(): Promise<World> {
  const created = await createWorld()
  worlds.push(created)
  return created
}

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((item) => item.close()))
})

const owner = { cookie: 'dsh-test=1' }
const ownerClient = { ...owner, 'x-ddn-client': '1' }

function reportBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    pageId: 'p_0123456789abcdef',
    seq: 1,
    focused: true,
    visibility: 'visible',
    sessionId: 'session-a',
    path: '/',
    runtime: 'web',
    ...overrides,
  })
}

describe('route admission', () => {
  it('returns framework-style 401 for a required route without a cookie', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/status`)
    expect(response.status).toBe(401)
    expect(await response.text()).toBe('unauthorized')
  })

  it('returns the status snapshot for the owner', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/status`, { headers: owner })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as Record<string, unknown>
    expect(body.version).toBe(PLUGIN_VERSION)
    expect(body.dsh).toBe('0.2.2-rc.5')
    expect(JSON.stringify(body)).not.toContain('token')
  })

  it('refuses a non-owner peer on status', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/status`, {
      headers: { cookie: 'dsh-test=1; role=remote' },
    })
    expect(response.status).toBe(403)
    const body = (await response.json()) as { type: string }
    expect(body.type).toContain('/forbidden')
  })

  it('denies unknown and prefix paths at the route table', async () => {
    const w = await world()
    expect((await fetch(`${w.base}/dnotify/unknown`, { headers: owner })).status).toBe(403)
    expect((await fetch(`${w.base}/dnotify`)).status).toBe(403)
  })

  it('rejects a data route without the client header', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...owner, 'content-type': 'application/json' },
      body: reportBody(),
    })
    expect(response.status).toBe(403)
    const body = (await response.json()) as { type: string }
    expect(body.type).toContain('/client-header-required')
  })

  it('rejects a cross-origin data request even with a cookie', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: {
        ...ownerClient,
        'content-type': 'application/json',
        origin: 'http://evil.example',
      },
      body: reportBody(),
    })
    expect(response.status).toBe(403)
    const body = (await response.json()) as { type: string }
    expect(body.type).toContain('/origin-mismatch')
  })

  it('returns 405 for the wrong method on a known route', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/status`, { method: 'POST', headers: owner })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET')
  })

  it('requires an explicit confirmation before unregistering', async () => {
    const w = await world()
    const missing = await fetch(`${w.base}/dnotify/uninstall-windows`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(missing.status).toBe(400)
    const confirmed = await fetch(`${w.base}/dnotify/uninstall-windows`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    })
    expect(confirmed.status).toBe(200)
    expect(await confirmed.json()).toEqual({ removed: true })
  })
})

describe('page reports and acknowledgements', () => {
  it('accepts a report, records the page, and refuses a stale sequence', async () => {
    const w = await world()
    const pageId = asPageId('p_0123456789abcdef')
    // A page that once held a stream and lost it is what the hint is for.
    w.registry.attach(pageId)
    w.registry.detach(pageId)
    const first = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: reportBody(),
    })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ accepted: true, stream: 'reconnect' })
    expect(w.registry.size).toBe(1)

    const stale = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: reportBody({ seq: 1, focused: false }),
    })
    expect(await stale.json()).toEqual({ accepted: false, reason: 'stale', stream: 'reconnect' })
  })

  it('drops the reconnect request once the page holds a stream', async () => {
    const w = await world()
    w.registry.attach(asPageId('p_0123456789abcdef'))
    const response = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: reportBody(),
    })
    expect(await response.json()).toEqual({ accepted: true })
  })

  it('does not ask a page that never held a stream', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: reportBody(),
    })
    expect(await response.json()).toEqual({ accepted: true })
  })

  it('rejects malformed and oversized bodies', async () => {
    const w = await world()
    const malformed = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: '{',
    })
    expect(malformed.status).toBe(400)
    const oversized = await fetch(`${w.base}/dnotify/pages/report`, {
      method: 'POST',
      headers: { ...ownerClient, 'content-type': 'application/json' },
      body: JSON.stringify({ filler: 'x'.repeat(5_000) }),
    })
    expect(oversized.status).toBe(413)
  })

  it('accepts each click id once', async () => {
    const w = await world()
    const ack = {
      clickId: 'c_0123456789abcdef',
      deliveryId: 'd_0123456789abcdef',
      entry: 'browser-sw',
      result: 'navigated',
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(`${w.base}/dnotify/ack`, {
        method: 'POST',
        headers: { ...ownerClient, 'content-type': 'application/json' },
        body: JSON.stringify(ack),
      })
      expect(response.status).toBe(204)
    }
    expect(w.onAck).toHaveBeenCalledTimes(1)
  })
})

describe('service worker and event stream', () => {
  it('serves the worker with scope header and ETag, then 304', async () => {
    const w = await world()
    const response = await fetch(`${w.base}/dnotify/sw.js`)
    expect(response.status).toBe(200)
    expect(response.headers.get('service-worker-allowed')).toBe('/')
    expect(response.headers.get('etag')).toBe('"test-etag"')
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    const cached = await fetch(`${w.base}/dnotify/sw.js`, {
      headers: { 'if-none-match': '"test-etag"' },
    })
    expect(cached.status).toBe(304)
  })

  it('opens an authenticated SSE stream and detaches on cancel', async () => {
    const w = await world()
    expect((await fetch(`${w.base}/dnotify/events?pageId=p_0123456789abcdef`)).status).toBe(401)

    const response = await fetch(`${w.base}/dnotify/events?pageId=p_0123456789abcdef`, {
      headers: ownerClient,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    const reader = response.body?.getReader()
    const first = await reader?.read()
    expect(new TextDecoder().decode(first?.value)).toContain('event: hello')
    await reader?.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const pageId = asPageId('p_0123456789abcdef')
    if (pageId === null) throw new Error('fixture page id is malformed')
    expect(w.registry.get(pageId)?.streams).toBe(0)
  })
})
