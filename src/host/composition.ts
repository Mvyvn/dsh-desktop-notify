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
import type { NotifyApi } from '../shared/api.ts'
import {
  ROUTES,
  type Runtime,
  type SelfCheckSnapshot,
  type StatusSnapshot,
} from '../shared/contract.ts'
import type { ClickTarget } from '../shared/target.ts'
import { PLUGIN_VERSION } from '../shared/version.ts'
import { type Activator, createActivator } from './activator.ts'
import { createNotifyApi } from './api.ts'
import type { PluginConfig } from './config.ts'
import { consumedLogPath } from './consumed-store.ts'
import { currentRuntime, runtimeFromProfile } from './desktop.ts'
import type { EntryUrl, HostContext, LoggerLike } from './dsh.ts'
import { EntryUrlCapture } from './entry-url.ts'
import { createFirefoxPrefManager } from './firefox-pref.ts'
import { createLauncher } from './launcher.ts'
import { ClickLedger, type ClickRecord, targetKindOfDetail } from './ledger.ts'
import { createSafeLogger } from './logger.ts'
import { Metrics } from './metrics.ts'
import type { NotificationBackend } from './native/backend.ts'
import { selectBackend } from './native/select.ts'
import { createNativeActivation } from './native-activation.ts'
import { createNotifier, type Notifier } from './notifier.ts'
import { PageRegistry } from './page-registry.ts'
import { notificationIconPath, packageRootFrom, serviceWorkerPath } from './paths.ts'
import { createRateLimiter } from './rate-limit.ts'
import { createAckHandler } from './routes/ack.ts'
import { createActivateHandler } from './routes/activate.ts'
import { createClickHandler } from './routes/click.ts'
import { createEventsHandler } from './routes/events.ts'
import { createFirefoxPrefHandler } from './routes/firefox-pref.ts'
import { type RouteHandlers, registerRoutes } from './routes/index.ts'
import { createPageReportHandler } from './routes/pages.ts'
import { createStartupReportHandler } from './routes/startup-report.ts'
import { createStatusHandler } from './routes/status.ts'
import { createSwHandler } from './routes/sw.ts'
import { createUninstallWindowsHandler } from './routes/uninstall.ts'
import { buildSelfCheck } from './self-check.ts'
import { startSessions } from './sessions.ts'
import { SseHub } from './sse-channel.ts'
import { createStartupReporter } from './startup.ts'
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
  readonly activator: Activator
  readonly notifier: Notifier
  readonly api: NotifyApi
  selfCheck(): SelfCheckSnapshot
  /** Await the one startup read the self-check needs, then report. */
  selfCheckReady(): Promise<SelfCheckSnapshot>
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
function lazyTokenService(
  secret: Uint8Array,
  origin: () => string,
  consumedPath: string | undefined,
): TokenService {
  let inner: TokenService | undefined
  const current = (): TokenService => {
    inner ??= createTokenService({
      secret,
      audience: origin(),
      ...(consumedPath === undefined ? {} : { consumedPath }),
    })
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
    consume(raw: string, nowMs?: number) {
      return current().consume(raw, nowMs)
    },
    release(jti: string) {
      current().release(jti)
    },
  }
}

/** Build the plugin's object graph around one host context. */
export async function compose(ctx: HostContext, config: PluginConfig): Promise<Composition> {
  const now = Date.now
  const startedAtMs = now()
  const root = packageRootFrom(import.meta.url)
  const stateDir = join(resolveHome(ctx), 'state', 'dsh-desktop-notify')
  const logger: LoggerLike = createSafeLogger(ctx.logger, { debug: () => config.debug })
  const ledger = new ClickLedger({ path: join(stateDir, 'clicks.jsonl') })
  const swLoader = createSwAssetLoader(serviceWorkerPath(root))
  let swAssetAvailable = false
  const swAssetReady = swLoader().then(
    (asset) => {
      swAssetAvailable = asset !== null
      return asset !== null
    },
    () => false,
  )

  const secretResult = await loadOrCreateSecret(tokenKeyPath(resolveHome(ctx)))
  // A degraded key lives only in memory, so every token from before this
  // process already fails after a restart; a memory-only journal is then
  // equivalent. With a durable key the reservations must be durable too.
  const token = lazyTokenService(
    secretResult.secret,
    () => ctx.webServer.getOrigin(),
    secretResult.degraded ? undefined : consumedLogPath(resolveHome(ctx)),
  )
  const registry = new PageRegistry({ now })
  const hub = new SseHub({ now })
  const metrics = new Metrics()
  const entry = new EntryUrlCapture(
    () => ctx.webServer.getOrigin(),
    () => {
      // Ask the providers again when the startup announcement was missed (a
      // plugin reload, for example): the token provider answers with a URL
      // carrying this process's launch token.
      const entries: EntryUrl[] = []
      ctx.emit?.('webserver/entry-url', `${ctx.webServer.getOrigin()}/`, entries)
      return entries
    },
  )
  const profileRuntime = runtimeFromProfile(ctx.get('profileContext'))
  const runtime = (): Runtime => profileRuntime ?? currentRuntime(registry)
  const launcher = createLauncher()
  const activator = createActivator({ registry, hub, entry, launcher, now, log: logger, runtime })

  const nativeActivation = createNativeActivation({ token, activator, log: logger })
  // Select the backend even when `native` starts false: the setting is live, so
  // enabling it later must not require a remount. The notifier still checks the
  // current value before showing anything.
  const backend: NotificationBackend | null = selectBackend({
    onActivate: (url) => {
      void nativeActivation(url).catch((error: unknown) => {
        logger.warn(
          { error: error instanceof Error ? error.name : 'unknown' },
          'native.activation-failed',
        )
      })
    },
    onError: (reason) => {
      logger.warn({ reason }, 'native.error')
    },
  })
  let nativeAvailable = false
  let nativeReason: string | null = null
  let nativeProbe: Promise<boolean> | undefined
  let nativeProbeFailedAt = 0
  const ensureNative = (): Promise<boolean> => {
    if (backend === null) return Promise.resolve(false)
    if (nativeAvailable) return Promise.resolve(true)
    if (nativeProbe !== undefined) return nativeProbe
    // A failed probe is retried only after a minute, on demand: a broken
    // backend must not spawn a helper per notification, and no timer polls it.
    if (nativeProbeFailedAt !== 0 && now() - nativeProbeFailedAt < 60_000) {
      return Promise.resolve(false)
    }
    nativeProbe = backend
      .probe()
      .then((available) => {
        nativeAvailable = available
        nativeReason = available ? null : (backend.unavailable?.() ?? 'probe-failed')
        if (!available) nativeProbeFailedAt = now()
        return available
      })
      .catch(() => {
        nativeProbeFailedAt = now()
        nativeReason = 'probe-failed'
        return false
      })
      .finally(() => {
        nativeProbe = undefined
      })
    return nativeProbe
  }
  const notifier = createNotifier({
    registry,
    hub,
    token,
    entry,
    metrics,
    native: { backend, ensureAvailable: ensureNative },
    config,
    now,
    log: logger,
    runtime,
    origin: () => ctx.webServer.getOrigin(),
    iconPath: notificationIconPath(root),
  })
  const api = createNotifyApi({ config, notifier, now })
  let disposed = false
  const startupReporter = createStartupReporter({
    ctx,
    notifier,
    logger,
    browserEnabled: () => config.browser,
    hasPage: () => registry.deliveryPages().some((page) => page.streams > 0),
  })

  ctx.effect(
    () =>
      ctx.on('webserver/entry-url', (baseUrl, entries) => {
        entry.capture(baseUrl, entries)
      }),
    'dsh-desktop-notify: entry-url capture',
  )
  ctx.effect(
    () =>
      ctx.on('webserver/request', (req, res, next) => {
        try {
          // A held credential makes every later request uninteresting. This
          // listener sits on the host's whole request path, so the cheap check
          // comes before building an absolute URL.
          if (!entry.available && typeof req.url === 'string') {
            // The request alone proves nothing: the token plugin has not run
            // yet, and a forged `?token=` would otherwise poison every later
            // deep link. The candidate is promoted only after the host answers
            // it below 400, which means the exchange was accepted.
            const candidate = entry.captureRequest(
              `${ctx.webServer.getOrigin()}${req.url}`,
              typeof req.method === 'string' ? req.method : undefined,
              req.headers.cookie,
            )
            if (candidate !== null) {
              let finished = false
              res.once('finish', () => {
                finished = true
                entry.confirm(candidate, res.statusCode)
              })
              res.once('close', () => {
                if (!finished) entry.discard(candidate)
              })
            }
          }
        } catch {
          // The listener runs before the network reply; a malformed URL is
          // simply not the credential exchange.
        }
        return next()
      }),
    'dsh-desktop-notify: entry-url request capture',
  )

  const reportLimiter = createRateLimiter({ windowMs: 60_000, limit: 120 })
  const ackLimiter = createRateLimiter({ windowMs: 60_000, limit: 120 })
  const clickLimiter = createRateLimiter({ windowMs: 60_000, limit: 30 })
  const activateLimiter = createRateLimiter({ windowMs: 60_000, limit: 30 })
  const firefoxLimiter = createRateLimiter({ windowMs: 60_000, limit: 12 })

  const snapshot = (): StatusSnapshot => {
    const pages = registry.snapshot()
    return {
      version: PLUGIN_VERSION,
      dsh: resolveDshVersion(ctx),
      runtime: runtime(),
      startedAtMs,
      pages: pages.map((page) => ({
        pageId: page.pageId,
        focused: page.focused,
        sessionId: page.sessionId,
        streams: page.streams,
        seq: page.seq,
        lastSeenAgeMs: Math.max(0, now() - page.lastSeenMs),
      })),
      native: {
        backend: backend?.kind ?? 'none',
        available: nativeAvailable,
        click: backend?.clickStatus?.() ?? 'unsupported',
        reason: nativeReason,
        ...(backend?.describe?.() ?? {}),
      },
      counters: metrics.snapshot(),
      sseDropped: hub.dropped,
      selfCheck: selfCheckFacts(),
      entryUrl: entry.available,
      recentClicks: ledger.recent(),
    }
  }

  const recordClick = (row: ClickRecord): void => {
    metrics.increment('clicks')
    void ledger.record(row)
  }

  const handlers: RouteHandlers = {
    status: createStatusHandler(snapshot),
    'firefox-pref': createFirefoxPrefHandler({
      manager: createFirefoxPrefManager(),
      origin: () => ctx.webServer.getOrigin(),
      limiter: firefoxLimiter,
      now,
    }),
    'startup-report': createStartupReportHandler(startupReporter),
    'uninstall-windows': createUninstallWindowsHandler({
      unregister: async () => (await backend?.unregister?.()) === true,
    }),
    sw: createSwHandler(swLoader, logger),
    events: createEventsHandler(registry, hub, {
      onAttached: () => startupReporter.pageAttached(),
    }),
    'pages-report': createPageReportHandler({ registry, limiter: reportLimiter, now, logger }),
    click: createClickHandler({
      token,
      registry,
      hub,
      entry,
      limiter: clickLimiter,
      runtime,
      now,
      recordClick,
    }),
    activate: createActivateHandler({
      token,
      activator,
      limiter: activateLimiter,
      runtime,
      now,
      recordClick,
    }),
    ack: createAckHandler({
      limiter: ackLimiter,
      now,
      logger,
      onAck: (ack) => {
        metrics.increment('clicks')
        void ledger.record({
          clickId: ack.clickId,
          entry: ack.entry,
          result: ack.result,
          targetKind: targetKindOfDetail(ack.detail),
          pageId: null,
          atMs: now(),
        })
      },
    }),
  }

  function selfCheckFacts(): SelfCheckSnapshot {
    return buildSelfCheck({
      version: PLUGIN_VERSION,
      dshVersion: resolveDshVersion(ctx),
      tokenDegraded: secretResult.degraded,
      routeCount: Object.keys(handlers).length,
      expectedRoutes: ROUTES.length - 1,
      swAsset: swAssetAvailable,
      nativeBackend: backend?.kind ?? 'none',
      nativeAvailable,
      nativeSetting: backend?.describe?.().setting ?? null,
      entryUrl: entry.available,
    })
  }
  registerRoutes(ctx, {
    handlers,
    logger,
    origin: () => ctx.webServer.getOrigin(),
  })
  startSessions(ctx, notifier, logger)
  startupReporter.start()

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
    activator,
    notifier,
    api,
    selfCheck: selfCheckFacts,
    selfCheckReady: async () => {
      await swAssetReady
      return selfCheckFacts()
    },
    dispose: async () => {
      if (disposed) return
      disposed = true
      api.close()
      startupReporter.dispose()
      hub.closeAll('shutdown')
      entry.reset()
      // A normal shutdown is the only moment this process can remove its
      // notifications from the OS history; the host allows five seconds for
      // the whole disposal and the backend bounds its own call.
      try {
        const cleared = await backend?.clearHistory?.()
        if (cleared === false) logger.debug({}, 'native.history-clear-failed')
      } catch {
        logger.debug({}, 'native.history-clear-failed')
      }
      await backend?.dispose()
    },
  }
}
