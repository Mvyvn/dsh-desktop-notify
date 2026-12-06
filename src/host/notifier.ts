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
 * returned a synchronous `queued` result.
 */

import { decideLane } from '../domain/lane.ts'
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
  if (intent.kind === EXTERNAL_KIND && !config.api) {
    // The API adapter checks this first; the notifier repeats it so a future
    // internal caller cannot bypass the user's API switch.
    return { enabled: false, silence: 'never' }
  }
  if (options?.skipKindSetting === true) {
    return { enabled: true, silence: options.silence ?? 'session' }
  }
  if (intent.kind === EXTERNAL_KIND) {
    // External pushes only arrive through the service, which always skips the
    // kind gate. Treating a stray external intent as disabled is safer than
    // silently delivering it without a user-visible switch.
    return { enabled: false, silence: 'never' }
  }
  return kindSettingOf(config.kindSettings, intent.kind, config.silence)
}

/** Build the notifier. */
export function createNotifier(deps: NotifierDeps): Notifier {
  const makeId = deps.makeDeliveryId ?? (() => makeDeliveryId())

  const prepare = (): PreparedDelivery => {
    const deliveryId = makeId()
    return {
      deliveryId,
      tag: `ddn:${deliveryId}`,
      createdAtMs: deps.now(),
    }
  }

  const nativeItem = (
    intent: NotificationIntent,
    prepared: PreparedDelivery,
    activationUrl: string | null,
  ): NotificationItem => ({
    deliveryId: prepared.deliveryId,
    title: intent.title,
    body: intent.body,
    tag: prepared.tag,
    activationUrl,
    targetKind: intent.target.kind,
    createdAtMs: prepared.createdAtMs,
  })

  const activationUrlFor = (intent: NotificationIntent, backend: NotificationBackend): string => {
    // A Windows Desktop toast must not open the default browser. The shell's
    // only registered entrance is `dsh://open`; page-level notifications are
    // the primary desktop path, so this is the no-page fallback.
    if (deps.runtime() === 'desktop' && backend.kind === 'win32-toast') {
      return DESKTOP_OPEN_URL
    }
    const token = deps.token.issue(intent.target)
    return `${deps.origin().replace(/\/+$/, '')}/dnotify/activate?t=${encodeURIComponent(token)}`
  }

  const showNative = async (
    intent: NotificationIntent,
    item: NotificationItem,
    backend: NotificationBackend,
  ): Promise<void> => {
    if (!(await deps.native.ensureAvailable())) {
      deps.metrics.increment('dropped')
      deps.log.warn({ reason: 'unavailable' }, 'delivery.native-disabled')
      return
    }
    const result = await backend.show(item)
    if (!result.ok) {
      deps.metrics.increment('dropped')
      deps.log.warn(
        { deliveryId: item.deliveryId, reason: result.reason },
        'delivery.native-failed',
      )
      return
    }
    deps.metrics.increment('deliveries')
    deps.metrics.increment('native')
    deps.log.info(
      { deliveryId: item.deliveryId, backend: backend.kind, kind: intent.kind },
      'delivery.native',
    )
  }

  return {
    async notify(intent, options) {
      const setting = settingFor(deps.config, intent, options)
      if (!setting.enabled) {
        deps.log.debug({ kind: intent.kind }, 'lane.kind-disabled')
        return { lane: 'silent', delivered: false, reason: 'kind-disabled' }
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
        return { lane: 'silent', delivered: false, reason: lane.reason }
      }

      const prepared = prepare()

      if (lane.kind === 'browser') {
        let deepLink: string
        try {
          deepLink = deps.entry.deepLink(intent.target)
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
        deps.log.debug({ lane: 'browser', pageId: lane.pageId, kind: intent.kind }, 'lane.decided')
        if (!deps.hub.send(lane.pageId, delivery)) {
          deps.metrics.increment('dropped')
          deps.log.warn({ lane: 'browser', pageId: lane.pageId }, 'delivery.browser-dropped')
          return { lane: 'browser', delivered: false, reason: 'page-gone' }
        }
        deps.metrics.increment('deliveries')
        deps.metrics.increment('browser')
        deps.log.info(
          { deliveryId: prepared.deliveryId, pageId: lane.pageId, kind: intent.kind },
          'delivery.browser',
        )
        return { lane: 'browser', delivered: true }
      }

      deps.log.debug({ lane: 'native', kind: intent.kind }, 'lane.decided')
      if (!deps.config.native) {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'native-disabled' }, 'delivery.native-disabled')
        return { lane: 'native', delivered: false, reason: 'native-disabled' }
      }
      const backend = deps.native.backend
      if (backend === null) {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'backend-missing' }, 'delivery.native-disabled')
        return { lane: 'native', delivered: false, reason: 'backend-missing' }
      }
      if (!(await deps.native.ensureAvailable())) {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'unavailable' }, 'delivery.native-disabled')
        return { lane: 'native', delivered: false, reason: 'unavailable' }
      }

      let activationUrl: string | null = null
      if (intent.target.kind !== 'none') {
        try {
          activationUrl = activationUrlFor(intent, backend)
        } catch {
          deps.metrics.increment('dropped')
          deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.native-failed')
          return { lane: 'native', delivered: false, reason: 'origin-unavailable' }
        }
      }

      const item = nativeItem(intent, prepared, activationUrl)
      const result = await backend.show(item)
      if (!result.ok) {
        deps.metrics.increment('dropped')
        deps.log.warn(
          { deliveryId: prepared.deliveryId, reason: result.reason },
          'delivery.native-failed',
        )
        return { lane: 'native', delivered: false, reason: result.reason }
      }
      deps.metrics.increment('deliveries')
      deps.metrics.increment('native')
      deps.log.info(
        { deliveryId: prepared.deliveryId, backend: backend.kind, kind: intent.kind },
        'delivery.native',
      )
      return { lane: 'native', delivered: true }
    },

    enqueue(intent, options) {
      const setting = settingFor(deps.config, intent, options)
      if (!setting.enabled) {
        deps.log.debug({ kind: intent.kind }, 'lane.kind-disabled')
        return { lane: 'silent', delivered: false, queued: false, reason: 'kind-disabled' }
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
        return { lane: 'silent', delivered: false, queued: false, reason: lane.reason }
      }

      const prepared = prepare()

      if (lane.kind === 'browser') {
        let deepLink: string
        try {
          deepLink = deps.entry.deepLink(intent.target)
        } catch {
          deps.metrics.increment('dropped')
          deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.browser-dropped')
          return { lane: 'browser', delivered: false, queued: false, reason: 'origin-unavailable' }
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
        deps.log.debug({ lane: 'browser', pageId: lane.pageId, kind: intent.kind }, 'lane.decided')
        if (!deps.hub.send(lane.pageId, delivery)) {
          deps.metrics.increment('dropped')
          deps.log.warn({ lane: 'browser', pageId: lane.pageId }, 'delivery.browser-dropped')
          return { lane: 'browser', delivered: false, queued: false, reason: 'page-gone' }
        }
        deps.metrics.increment('deliveries')
        deps.metrics.increment('browser')
        deps.log.info(
          { deliveryId: prepared.deliveryId, pageId: lane.pageId, kind: intent.kind },
          'delivery.browser',
        )
        return { lane: 'browser', delivered: true, queued: true }
      }

      deps.log.debug({ lane: 'native', kind: intent.kind }, 'lane.decided')
      if (!deps.config.native) {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'native-disabled' }, 'delivery.native-disabled')
        return { lane: 'native', delivered: false, queued: false, reason: 'native-disabled' }
      }
      const backend = deps.native.backend
      if (backend === null) {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'backend-missing' }, 'delivery.native-disabled')
        return { lane: 'native', delivered: false, queued: false, reason: 'backend-missing' }
      }

      let activationUrl: string | null = null
      if (intent.target.kind !== 'none') {
        try {
          activationUrl = activationUrlFor(intent, backend)
        } catch {
          deps.metrics.increment('dropped')
          deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.native-failed')
          return { lane: 'native', delivered: false, queued: false, reason: 'origin-unavailable' }
        }
      }

      const item = nativeItem(intent, prepared, activationUrl)
      void showNative(intent, item, backend).catch((error: unknown) => {
        deps.metrics.increment('dropped')
        deps.log.warn(
          {
            deliveryId: prepared.deliveryId,
            error: error instanceof Error ? error.name : 'unknown',
          },
          'delivery.native-failed',
        )
      })
      return { lane: 'native', delivered: false, queued: true }
    },
  }
}
