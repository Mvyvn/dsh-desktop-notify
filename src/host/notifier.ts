// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The one place a notification intent becomes a delivery.
 *
 * The lane is decided once, before the channel is touched. A browser write
 * that fails is dropped — it is never retried on the native channel — because
 * the second attempt is exactly the "one event, two notifications" failure
 * this design forbids.
 *
 * `notify()` waits for the channel so host events can be logged with the real
 * result. `enqueue()` accepts the intent immediately and lets a native `show()`
 * finish in the background; the external API uses it because v2's service
 * returned a synchronous `queued` result. Both entry points share one
 * resolution: only the native terminal step and the returned flags differ.
 */

import { decideLane, type NativeReason } from '../domain/lane.ts'
import type { NotificationIntent } from '../domain/notification.ts'
import type { Delivery, Runtime } from '../shared/contract.ts'
import { type DeliveryId, makeDeliveryId } from '../shared/ids.ts'
import { EXTERNAL_KIND, kindSettingOf, type SilenceMode } from '../shared/kinds.ts'
import type { ClickTarget } from '../shared/target.ts'
import type { PluginConfig } from './config.ts'
import { DESKTOP_OPEN_URL } from './desktop.ts'
import type { LoggerLike } from './dsh.ts'
import type { EntryUrlCapture } from './entry-url.ts'
import type { Metrics } from './metrics.ts'
import type { NotificationBackend, NotificationItem } from './native/backend.ts'
import type { PageRegistry } from './page-registry.ts'
import type { SseHub } from './sse-channel.ts'
import type { TokenService } from './token.ts'

/** The native channel as the notifier sees it. */
export interface NativePort {
  readonly backend: NotificationBackend | null
  /** Probe once (cached by the caller) and report whether `show` can work. */
  ensureAvailable(): Promise<boolean>
}

/** Dependencies of the notifier. */
export interface NotifierDeps {
  readonly registry: PageRegistry
  readonly hub: SseHub
  readonly token: TokenService
  readonly entry: EntryUrlCapture
  readonly metrics: Metrics
  readonly native: NativePort
  readonly config: PluginConfig
  readonly now: () => number
  readonly log: LoggerLike
  readonly runtime: () => Runtime
  readonly origin: () => string
  /** Absolute PNG path used as the native notification logo. */
  readonly iconPath?: string | null
  readonly makeDeliveryId?: () => DeliveryId
}

/** Per-call lane overrides. The external API uses both fields. */
export interface NotifyOptions {
  /** Override the silence policy for this call. */
  readonly silence?: SilenceMode
  /** Skip per-kind settings; external pushes have no DSH event row. */
  readonly skipKindSetting?: boolean
}

/** What one intent produced. */
export interface NotifyOutcome {
  readonly lane: 'browser' | 'native' | 'silent'
  readonly delivered: boolean
  /** Set by `enqueue()`: native display continues after the call returns. */
  readonly queued?: boolean
  readonly reason?: string
}

/** The notifier port. */
export interface Notifier {
  notify(intent: NotificationIntent, options?: NotifyOptions): Promise<NotifyOutcome>
  enqueue(intent: NotificationIntent, options?: NotifyOptions): NotifyOutcome
}

interface EffectiveSetting {
  readonly enabled: boolean
  readonly silence: SilenceMode
}

interface PreparedDelivery {
  readonly deliveryId: DeliveryId
  readonly tag: string
  readonly createdAtMs: number
}

/**
 * What one intent resolved to: a final outcome, or an item the caller must
 * show on the native channel itself.
 */
type Resolution =
  | { readonly kind: 'done'; readonly outcome: NotifyOutcome }
  | {
      readonly kind: 'native'
      readonly intent: NotificationIntent
      readonly item: NotificationItem
      readonly backend: NotificationBackend
      readonly laneReason: NativeReason
    }

function sessionIdOf(target: ClickTarget): string | null {
  return target.kind === 'session' ? target.sessionId : null
}

function gateSessionIds(intent: NotificationIntent): readonly string[] {
  if (intent.sessionIds !== undefined) return intent.sessionIds
  const id = sessionIdOf(intent.target)
  return id === null ? [] : [id]
}

function settingFor(
  config: PluginConfig,
  intent: NotificationIntent,
  options: NotifyOptions | undefined,
): EffectiveSetting {
  if (intent.kind === EXTERNAL_KIND) {
    // External pushes arrive only through the service, which always skips the
    // kind gate; the user's API switch still governs. A stray external intent
    // without the skip flag is treated as disabled rather than delivered
    // without a user-visible switch.
    return options?.skipKindSetting === true && config.api
      ? { enabled: true, silence: options.silence ?? 'session' }
      : { enabled: false, silence: 'never' }
  }
  if (options?.skipKindSetting === true) {
    return { enabled: true, silence: options.silence ?? 'session' }
  }
  return kindSettingOf(config.kindSettings, intent.kind, config.silence)
}

function prepare(deps: NotifierDeps): PreparedDelivery {
  const deliveryId = deps.makeDeliveryId === undefined ? makeDeliveryId() : deps.makeDeliveryId()
  return {
    deliveryId,
    tag: `ddn:${deliveryId}`,
    createdAtMs: deps.now(),
  }
}

function nativeItem(
  intent: NotificationIntent,
  prepared: PreparedDelivery,
  activationUrl: string | null,
  iconPath: string | null | undefined,
): NotificationItem {
  return {
    deliveryId: prepared.deliveryId,
    title: intent.title,
    body: intent.body,
    tag: prepared.tag,
    activationUrl,
    iconPath: iconPath ?? null,
    targetKind: intent.target.kind,
    createdAtMs: prepared.createdAtMs,
  }
}

function activationUrlFor(
  deps: NotifierDeps,
  intent: NotificationIntent,
  backend: NotificationBackend,
): string | null {
  // A Windows Desktop toast must not open the default browser. The shell's
  // only registered entrance is `dsh://open`; page-level notifications are
  // the primary desktop path, so this is the no-page fallback. When the
  // entrance is known to be missing the toast still displays without one:
  // a launch that cannot work only pretends the click is alive.
  if (deps.runtime() === 'desktop' && backend.kind === 'win32-toast') {
    return backend.launchStatus?.() === 'unavailable' ? null : DESKTOP_OPEN_URL
  }
  const token = deps.token.issue(intent.target)
  return `${deps.origin().replace(/\/+$/, '')}/dnotify/activate?t=${encodeURIComponent(token)}`
}

async function showNative(
  deps: NotifierDeps,
  intent: NotificationIntent,
  item: NotificationItem,
  backend: NotificationBackend,
  laneReason: NativeReason,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  if (!(await deps.native.ensureAvailable())) {
    deps.metrics.increment('dropped')
    deps.log.warn({ reason: 'unavailable', lane: laneReason }, 'delivery.native-disabled')
    return { ok: false, reason: 'unavailable' }
  }
  const result = await backend.show(item)
  if (!result.ok) {
    deps.metrics.increment('dropped')
    deps.log.warn(
      { deliveryId: item.deliveryId, reason: result.reason, lane: laneReason },
      'delivery.native-failed',
    )
    return { ok: false, reason: result.reason }
  }
  deps.metrics.increment('deliveries')
  deps.metrics.increment('native')
  // `lane` answers the question a browser notification would have raised:
  // why this event took the native channel at all.
  deps.log.info(
    { deliveryId: item.deliveryId, backend: backend.kind, kind: intent.kind, lane: laneReason },
    'delivery.native',
  )
  return { ok: true }
}

/**
 * Send one browser-lane delivery.
 *
 * A failed deep-link build or a vanished page is final: the intent is never
 * retried on the native channel.
 */
function sendBrowser(
  deps: NotifierDeps,
  intent: NotificationIntent,
  prepared: PreparedDelivery,
  pageId: string,
): NotifyOutcome {
  let deepLink: string
  try {
    // The page that receives this delivery already holds a session; putting
    // the process entry credential into its history or service-worker data
    // would only widen the exposure window.
    deepLink = deps.entry.pageDeepLink(intent.target)
  } catch {
    deps.metrics.increment('dropped')
    deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.browser-dropped')
    return { lane: 'browser', delivered: false, reason: 'origin-unavailable' }
  }
  const delivery: Delivery = {
    deliveryId: prepared.deliveryId,
    target: intent.target,
    title: intent.title,
    body: intent.body,
    tag: prepared.tag,
    createdAtMs: prepared.createdAtMs,
    deepLink,
  }
  deps.log.debug({ lane: 'browser', pageId, kind: intent.kind }, 'lane.decided')
  if (!deps.hub.send(pageId, delivery)) {
    deps.metrics.increment('dropped')
    deps.log.warn({ lane: 'browser', pageId }, 'delivery.browser-dropped')
    return { lane: 'browser', delivered: false, reason: 'page-gone' }
  }
  deps.metrics.increment('deliveries')
  deps.metrics.increment('browser')
  deps.log.info({ deliveryId: prepared.deliveryId, pageId, kind: intent.kind }, 'delivery.browser')
  return { lane: 'browser', delivered: true }
}

/**
 * Decide one intent's lane.
 *
 * Everything up to the native show happens here, once: the browser lane is
 * delivered, and every refusal returns an outcome. A native result leaves the
 * show to the caller, because `notify()` awaits it while `enqueue()` does not.
 */
function resolve(
  deps: NotifierDeps,
  intent: NotificationIntent,
  options: NotifyOptions | undefined,
): Resolution {
  const setting = settingFor(deps.config, intent, options)
  if (!setting.enabled) {
    deps.log.debug({ kind: intent.kind }, 'lane.kind-disabled')
    return {
      kind: 'done',
      outcome: { lane: 'silent', delivered: false, reason: 'kind-disabled' },
    }
  }
  const lane = decideLane({
    runtime: deps.runtime(),
    sessionId: sessionIdOf(intent.target),
    sessionIds: gateSessionIds(intent),
    mode: setting.silence,
    browser: deps.config.browser,
    pages: deps.registry.deliveryPages(),
    now: deps.now(),
  })

  if (lane.kind === 'silent') {
    deps.log.debug({ lane: 'silent', reason: lane.reason, kind: intent.kind }, 'lane.decided')
    return { kind: 'done', outcome: { lane: 'silent', delivered: false, reason: lane.reason } }
  }

  const prepared = prepare(deps)

  if (lane.kind === 'browser') {
    return { kind: 'done', outcome: sendBrowser(deps, intent, prepared, lane.pageId) }
  }

  deps.log.debug({ lane: 'native', reason: lane.reason, kind: intent.kind }, 'lane.decided')
  if (!deps.config.native) {
    deps.metrics.increment('dropped')
    deps.log.warn({ reason: 'native-disabled' }, 'delivery.native-disabled')
    return {
      kind: 'done',
      outcome: { lane: 'native', delivered: false, reason: 'native-disabled' },
    }
  }
  const backend = deps.native.backend
  if (backend === null) {
    deps.metrics.increment('dropped')
    deps.log.warn({ reason: 'backend-missing' }, 'delivery.native-disabled')
    return {
      kind: 'done',
      outcome: { lane: 'native', delivered: false, reason: 'backend-missing' },
    }
  }

  let activationUrl: string | null = null
  if (intent.target.kind !== 'none') {
    try {
      activationUrl = activationUrlFor(deps, intent, backend)
    } catch {
      deps.metrics.increment('dropped')
      deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.native-failed')
      return {
        kind: 'done',
        outcome: { lane: 'native', delivered: false, reason: 'origin-unavailable' },
      }
    }
  }

  const item = nativeItem(intent, prepared, activationUrl, deps.iconPath)
  return { kind: 'native', intent, item, backend, laneReason: lane.reason }
}

/** Build the notifier. */
export function createNotifier(deps: NotifierDeps): Notifier {
  return {
    async notify(intent, options) {
      const resolved = resolve(deps, intent, options)
      if (resolved.kind === 'done') return resolved.outcome
      const shown = await showNative(
        deps,
        resolved.intent,
        resolved.item,
        resolved.backend,
        resolved.laneReason,
      )
      return shown.ok
        ? { lane: 'native', delivered: true }
        : { lane: 'native', delivered: false, reason: shown.reason }
    },

    enqueue(intent, options) {
      const resolved = resolve(deps, intent, options)
      if (resolved.kind === 'done') {
        return { ...resolved.outcome, queued: resolved.outcome.delivered }
      }
      void showNative(
        deps,
        resolved.intent,
        resolved.item,
        resolved.backend,
        resolved.laneReason,
      ).catch((error: unknown) => {
        deps.metrics.increment('dropped')
        deps.log.warn(
          {
            deliveryId: resolved.item.deliveryId,
            error: error instanceof Error ? error.name : 'unknown',
          },
          'delivery.native-failed',
        )
      })
      return { lane: 'native', delivered: false, queued: true }
    },
  }
}
