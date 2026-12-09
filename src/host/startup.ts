// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * One startup brief per host process.
 *
 * The brief counts only profile-installed (user) bundles, not the shipped
 * profile layers. The optional upgrade count comes from dsh-market's public
 * update summary: the page fetches it with the user's cookie and reports the
 * number here, because the host has no browser session of its own.
 */

import { buildNotification } from '../domain/notification.ts'
import type { HostContext, LoggerLike } from './dsh.ts'
import type { Notifier } from './notifier.ts'

const STARTUP_FLAG = Symbol.for('dsh-desktop-notify.startup-brief.v1')
const MARKET_NAMES = new Set(['dshmarket', 'dsh-market'])

/** Counts shown in the brief. */
export interface StartupSummary {
  readonly loaded: number
  readonly abnormal: number
  readonly disabled: number
  readonly marketEnabled: boolean
}

/** The startup reporter the route and composition share. */
export interface StartupReporter {
  start(): void
  /** NULL means the market check failed; omit the upgrade clause. */
  reportUpdatable(value: unknown): void
  /** A page opened its delivery stream; the market can now be read. */
  pageAttached(): void
  /** Cancel the pending update wait; a later timer must not notify. */
  dispose(): void
}

/** Construction seams for the reporter. */
export interface StartupReporterOptions {
  readonly ctx: HostContext
  readonly notifier: Notifier
  readonly logger: LoggerLike
  /** How long to wait for the first page. */
  readonly updateWaitMs?: number
  /** How long a page's market check may take once the page is attached. */
  readonly marketWaitMs?: number
  /** Quiet period after the loader settles. */
  readonly settleMs?: number
  /** Whether the browser lane is on; with it on, wait for a page to open. */
  readonly browserEnabled?: () => boolean
  /** Whether at least one page currently holds a stream. */
  readonly hasPage?: () => boolean
  /** Tests set false so one process can create multiple reporters. */
  readonly once?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function arrayOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function bundleName(bundle: Record<string, unknown>): string | null {
  return stringOf(bundle.name)
}

/** Count the loader entries a user-installed bundle contributes. */
export function summarizeUserPlugins(
  plugins: readonly unknown[],
  bundles: readonly unknown[],
): StartupSummary {
  const userBundles = bundles.filter(
    (bundle) => isRecord(bundle) && bundle.installed === true && bundle.availability === 'profile',
  )
  const entryIds = new Set<string>()
  const moduleNames = new Set<string>()
  for (const bundle of userBundles) {
    if (!isRecord(bundle)) continue
    const name = bundleName(bundle)
    if (name !== null) moduleNames.add(name)
    for (const row of arrayOf(bundle.rows)) {
      if (!isRecord(row)) continue
      const entryId = stringOf(row.entryId)
      if (entryId !== null) entryIds.add(entryId)
      const moduleName = stringOf(row.moduleName)
      if (moduleName !== null) moduleNames.add(moduleName)
    }
  }

  let loaded = 0
  let abnormal = 0
  let disabled = 0
  const seen = new Set<string>()
  for (const plugin of plugins) {
    if (!isRecord(plugin)) continue
    const entryId = stringOf(plugin.entryId)
    const moduleName = stringOf(plugin.moduleName)
    const matched =
      (entryId !== null && entryIds.has(entryId)) ||
      (moduleName !== null && moduleNames.has(moduleName))
    if (!matched) continue
    const identity = entryId ?? moduleName ?? ''
    if (seen.has(identity)) continue
    seen.add(identity)
    if (plugin.enabled !== true) disabled += 1
    else if (plugin.fiberPhase === 'active') loaded += 1
    else abnormal += 1
  }

  // A disabled bundle has no live loader entries, so its rows are counted
  // from the bundle patch itself.
  for (const bundle of userBundles) {
    if (!isRecord(bundle) || bundle.enabled !== false) continue
    const rows = arrayOf(bundle.rows)
    if (rows.length === 0) {
      disabled += 1
      continue
    }
    for (const row of rows) {
      if (!isRecord(row)) continue
      const identity = stringOf(row.entryId) ?? stringOf(row.moduleName) ?? ''
      if (seen.has(identity)) continue
      seen.add(identity)
      disabled += 1
    }
  }

  const marketEnabled = bundles.some((bundle) => {
    if (!isRecord(bundle)) return false
    const name = bundleName(bundle)
    return (
      name !== null &&
      MARKET_NAMES.has(name) &&
      bundle.installed === true &&
      bundle.enabled === true
    )
  })
  return { loaded, abnormal, disabled, marketEnabled }
}

/** Build the one-line body, omitting upgrades when the count is unknown. */
export function startupBody(summary: StartupSummary, updatable: number | null): string {
  const base =
    `共有${summary.loaded}个插件成功加载，` +
    `${summary.abnormal}个插件运行异常，` +
    `${summary.disabled}个插件未启用`
  return summary.marketEnabled && updatable !== null ? `${base}，${updatable}个插件可升级` : base
}

/** Build the reporter; it runs once per process unless `once: false`. */
export function createStartupReporter(options: StartupReporterOptions): StartupReporter {
  const once = options.once !== false
  const updateWaitMs = options.updateWaitMs ?? 5_000
  const marketWaitMs = options.marketWaitMs ?? 8_000
  const settleMs = options.settleMs ?? 100
  const browserEnabled = options.browserEnabled ?? (() => false)
  const hasPage = options.hasPage ?? (() => false)
  let started = false
  let sent = false
  let disposed = false
  let summary: StartupSummary | null = null
  let updatable: number | null = null
  let reported = false
  let startedAt = 0
  let pageSeenAt = 0
  let timer: NodeJS.Timeout | null = null

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const send = (): void => {
    if (disposed || sent || summary === null) return
    sent = true
    clearTimer()
    const intent = buildNotification({
      kind: 'startup',
      sessionId: null,
      sessionTitle: null,
      detail: startupBody(summary, updatable),
      target: { kind: 'page', page: 'plugins' },
    })
    void options.notifier.notify(intent).catch((error: unknown) => {
      options.logger.error(
        { error: error instanceof Error ? error.name : 'unknown' },
        'startup.notify-failed',
      )
    })
  }

  /** Remember the first page that can run the market check. */
  const observePage = (): void => {
    if (pageSeenAt === 0 && hasPage()) pageSeenAt = Date.now()
  }

  /**
   * When the brief can go out: now, at a deadline, or only on the next event.
   *
   * The page is both the browser lane's target and the market's only reader,
   * so with no page attached there are two reasons to wait for one: showing
   * the brief in the browser instead of the native fallback, and reading the
   * count. Once a page is attached, the count gets its own window from that
   * moment. Nothing polls: a page attach and a market report are events, and a
   * deadline is one cancellable timer.
   */
  const verdict = ():
    | { readonly kind: 'send' }
    | { readonly kind: 'wait-until'; readonly atMs: number }
    | { readonly kind: 'wait-for-event' } => {
    if (summary === null) return { kind: 'wait-for-event' }
    const now = Date.now()
    if (pageSeenAt === 0) {
      if (!browserEnabled() && (!summary.marketEnabled || reported)) return { kind: 'send' }
      const atMs = startedAt + updateWaitMs
      return now >= atMs ? { kind: 'send' } : { kind: 'wait-until', atMs }
    }
    if (!summary.marketEnabled || reported) return { kind: 'send' }
    const atMs = pageSeenAt + marketWaitMs
    return now >= atMs ? { kind: 'send' } : { kind: 'wait-until', atMs }
  }

  const maybeSend = (): void => {
    if (disposed || sent) return
    observePage()
    const decision = verdict()
    if (decision.kind === 'send') {
      send()
      return
    }
    clearTimer()
    if (decision.kind === 'wait-for-event') return
    const delay = Math.max(0, decision.atMs - Date.now())
    timer = setTimeout(() => {
      timer = null
      maybeSend()
    }, delay)
    timer.unref?.()
  }

  const settle = async (): Promise<void> => {
    const loader = options.ctx.get('loader')
    if (isRecord(loader) && typeof loader.await === 'function') {
      await Promise.race([
        (loader.await as () => Promise<void>)(),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2_000)
          t.unref?.()
        }),
      ]).catch(() => undefined)
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, settleMs)
      t.unref?.()
    })
  }

  const collect = async (): Promise<StartupSummary | null> => {
    const manager = options.ctx.get('pluginManager')
    if (!isRecord(manager) || typeof manager.listPlugins !== 'function') return null
    if (typeof manager.listBundles !== 'function') return null
    try {
      const [plugins, bundles] = await Promise.all([
        (manager.listPlugins as () => Promise<unknown[]>)(),
        (manager.listBundles as () => Promise<unknown[]>)(),
      ])
      return summarizeUserPlugins(arrayOf(plugins), arrayOf(bundles))
    } catch (error: unknown) {
      options.logger.warn(
        { error: error instanceof Error ? error.name : 'unknown' },
        'startup.inventory-failed',
      )
      return null
    }
  }

  return {
    start() {
      if (started) return
      started = true
      if (once) {
        const g = globalThis as Record<PropertyKey, unknown>
        if (g[STARTUP_FLAG] === true) return
        g[STARTUP_FLAG] = true
      }
      void (async () => {
        await settle()
        if (disposed) return
        summary = await collect()
        if (disposed) return
        if (summary === null) {
          options.logger.debug({}, 'startup.skipped')
          return
        }
        options.logger.debug({ ...summary }, 'startup.summary')
        startedAt = Date.now()
        maybeSend()
      })()
    },
    pageAttached() {
      if (disposed || sent) return
      if (pageSeenAt === 0) pageSeenAt = Date.now()
      maybeSend()
    },
    reportUpdatable(value) {
      // The brief is final once sent; a late page report changes nothing.
      if (disposed || sent) return
      // A null answer means the page finished its check and the market could
      // not answer; waiting longer cannot improve the brief.
      reported = true
      updatable =
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
      maybeSend()
    },
    dispose() {
      disposed = true
      clearTimer()
    },
  }
}
