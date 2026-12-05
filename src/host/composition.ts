// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The dependency-injection root.
 *
 * Every concrete service is constructed here and passed by interface; other
 * modules never build their own registry, hub, secret, or limiter. The
 * returned object is what a later milestone (notifier, activator) extends,
 * and `dispose()` is the only shutdown path.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StatusSnapshot } from '../shared/contract.ts'
import type { ClickTarget } from '../shared/target.ts'
import { PLUGIN_VERSION } from '../shared/version.ts'
import type { PluginConfig } from './config.ts'
import type { HostContext, LoggerLike } from './dsh.ts'
import { EntryUrlCapture } from './entry-url.ts'
import { Metrics } from './metrics.ts'
import { PageRegistry } from './page-registry.ts'
import { packageRootFrom, serviceWorkerPath } from './paths.ts'
import { createRateLimiter } from './rate-limit.ts'
import { createAckHandler } from './routes/ack.ts'
import { createEventsHandler } from './routes/events.ts'
import { type RouteHandlers, registerRoutes } from './routes/index.ts'
import { createPageReportHandler } from './routes/pages.ts'
import { createStatusHandler } from './routes/status.ts'
import { createSwHandler } from './routes/sw.ts'
import { SseHub } from './sse-channel.ts'
import { createSwAssetLoader } from './sw-asset.ts'
import { createTokenService, loadOrCreateSecret, type TokenService, tokenKeyPath } from './token.ts'

/** The wired plugin. */
export interface Composition {
  readonly config: PluginConfig
  readonly token: TokenService
  readonly registry: PageRegistry
  readonly hub: SseHub
  readonly metrics: Metrics
  readonly entry: EntryUrlCapture
  dispose(): Promise<void>
}

/** Read the harness home, preferring the service the host provides. */
function resolveHome(ctx: HostContext): string {
  const provider = ctx.get('dshHomePath')
  if (typeof provider === 'function') {
    const value: unknown = provider()
    if (typeof value === 'string' && value.length > 0) return value
  }
  const fromEnvironment = process.env.DSH_HOME
  if (fromEnvironment !== undefined && fromEnvironment.trim() !== '') return fromEnvironment
  return join(homedir(), '.dsh')
}

/** DSH's own version, when the host exposes it; `unknown` rather than a guess. */
function resolveDshVersion(ctx: HostContext): string {
  const provided = ctx.get('dshVersion')
  if (typeof provided === 'string' && provided.length > 0) return provided
  const fromEnvironment = process.env.DSH_VERSION
  return fromEnvironment !== undefined && fromEnvironment.trim() !== ''
    ? fromEnvironment
    : 'unknown'
}

/**
 * A token service whose audience resolves on first use: the webserver origin
 * is unavailable until the listener binds, while route registration is sync.
 */
function lazyTokenService(secret: Uint8Array, origin: () => string): TokenService {
  let inner: TokenService | undefined
  const current = (): TokenService => {
    inner ??= createTokenService({ secret, audience: origin() })
    return inner
  }
  return {
    get audience() {
      return current().audience
    },
    issue(target: ClickTarget, nowMs?: number) {
      return current().issue(target, nowMs)
    },
    verify(raw: string, nowMs?: number) {
      return current().verify(raw, nowMs)
    },
  }
}

/** Build the plugin's object graph around one host context. */
export async function compose(ctx: HostContext, config: PluginConfig): Promise<Composition> {
  const now = Date.now
  const startedAtMs = now()
  const logger: LoggerLike = ctx.logger
  const root = packageRootFrom(import.meta.url)

  const secretResult = await loadOrCreateSecret(tokenKeyPath(resolveHome(ctx)))
  const token = lazyTokenService(secretResult.secret, () => ctx.webServer.getOrigin())
  const registry = new PageRegistry({ now })
  const hub = new SseHub({ now })
  const metrics = new Metrics()
  const entry = new EntryUrlCapture(() => ctx.webServer.getOrigin())

  ctx.effect(
    () =>
      ctx.on('webserver/entry-url', (baseUrl, entries) => {
        entry.capture(baseUrl, entries)
      }),
    'dsh-desktop-notify: entry-url capture',
  )

  const reportLimiter = createRateLimiter({ windowMs: 60_000, limit: 120 })
  const ackLimiter = createRateLimiter({ windowMs: 60_000, limit: 120 })

  const snapshot = (): StatusSnapshot => {
    const pages = registry.snapshot()
    let latest = pages[0]
    for (const page of pages) {
      if (latest === undefined || page.lastSeenMs > latest.lastSeenMs) latest = page
    }
    return {
      version: PLUGIN_VERSION,
      dsh: resolveDshVersion(ctx),
      runtime: latest?.runtime ?? 'web',
      startedAtMs,
      pages: pages.map((page) => ({
        pageId: page.pageId,
        focused: page.focused,
        sessionId: page.sessionId,
        streams: page.streams,
        seq: page.seq,
        lastSeenAgeMs: Math.max(0, now() - page.lastSeenMs),
      })),
      native: { backend: 'none', available: false },
      counters: metrics.snapshot(),
      selfCheck: {
        ok: !secretResult.degraded,
        checks: [
          {
            name: 'token-key',
            ok: !secretResult.degraded,
            ...(secretResult.reason === undefined ? {} : { detail: secretResult.reason }),
          },
        ],
      },
      entryUrl: entry.available,
      recentClicks: [],
    }
  }

  const handlers: RouteHandlers = {
    status: createStatusHandler(snapshot),
    sw: createSwHandler(createSwAssetLoader(serviceWorkerPath(root)), logger),
    events: createEventsHandler(registry, hub),
    'pages-report': createPageReportHandler({ registry, limiter: reportLimiter, now, logger }),
    ack: createAckHandler({
      limiter: ackLimiter,
      now,
      logger,
      onAck: () => {
        metrics.increment('clicks')
      },
    }),
  }
  registerRoutes(ctx, { handlers, logger })

  ctx.effect(
    () => () => {
      hub.closeAll('shutdown')
      entry.reset()
    },
    'dsh-desktop-notify: streams',
  )

  return {
    config,
    token,
    registry,
    hub,
    metrics,
    entry,
    dispose: async () => {
      hub.closeAll('shutdown')
      entry.reset()
    },
  }
}
