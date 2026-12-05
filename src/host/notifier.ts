// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The one place a notification intent becomes a delivery.
 *
 * The lane is decided once, before the channel is touched. A browser write
 * that fails is dropped — it is never retried on the native channel — because
 * the second attempt is exactly the "one event, two notifications" failure
 * this design forbids.
 */

import { decideLane } from '../domain/lane.ts'
import type { NotificationIntent } from '../domain/notification.ts'
import type { Delivery, Runtime } from '../shared/contract.ts'
import { type DeliveryId, makeDeliveryId } from '../shared/ids.ts'
import { kindSettingOf } from '../shared/kinds.ts'
import type { ClickTarget } from '../shared/target.ts'
import type { PluginConfig } from './config.ts'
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

/** What one intent produced. */
export interface NotifyOutcome {
  readonly lane: 'browser' | 'native' | 'silent'
  readonly delivered: boolean
  readonly reason?: string
}

/** The notifier port. */
export interface Notifier {
  notify(intent: NotificationIntent): Promise<NotifyOutcome>
}

function sessionIdOf(target: ClickTarget): string | null {
  return target.kind === 'session' ? target.sessionId : null
}

/** Build the notifier. */
export function createNotifier(deps: NotifierDeps): Notifier {
  const makeId = deps.makeDeliveryId ?? (() => makeDeliveryId())

  return {
    async notify(intent) {
      const setting = kindSettingOf(deps.config.kindSettings, intent.kind, deps.config.silence)
      if (!setting.enabled) {
        deps.log.debug({ kind: intent.kind }, 'lane.kind-disabled')
        return { lane: 'silent', delivered: false, reason: 'kind-disabled' }
      }
      const lane = decideLane({
        runtime: deps.runtime(),
        sessionId: sessionIdOf(intent.target),
        mode: setting.silence,
        browser: deps.config.browser,
        pages: deps.registry.deliveryPages(),
        now: deps.now(),
      })

      if (lane.kind === 'silent') {
        deps.log.debug({ lane: 'silent', reason: lane.reason, kind: intent.kind }, 'lane.decided')
        return { lane: 'silent', delivered: false, reason: lane.reason }
      }

      const deliveryId = makeId()
      const tag = `ddn:${deliveryId}`
      const createdAtMs = deps.now()
      const deepLink = deps.entry.deepLink(intent.target)

      if (lane.kind === 'browser') {
        const delivery: Delivery = {
          deliveryId,
          target: intent.target,
          title: intent.title,
          body: intent.body,
          tag,
          createdAtMs,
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
        deps.log.info({ deliveryId, pageId: lane.pageId, kind: intent.kind }, 'delivery.browser')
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

      let activationUrl: string
      try {
        const token = deps.token.issue(intent.target)
        activationUrl = `${deps.origin().replace(/\/+$/, '')}/dnotify/activate?t=${encodeURIComponent(token)}`
      } catch {
        deps.metrics.increment('dropped')
        deps.log.warn({ reason: 'origin-unavailable' }, 'delivery.native-failed')
        return { lane: 'native', delivered: false, reason: 'origin-unavailable' }
      }

      const item: NotificationItem = {
        deliveryId,
        title: intent.title,
        body: intent.body,
        tag,
        activationUrl,
        targetKind: intent.target.kind,
        createdAtMs,
      }
      const result = await backend.show(item)
      if (!result.ok) {
        deps.metrics.increment('dropped')
        deps.log.warn({ deliveryId, reason: result.reason }, 'delivery.native-failed')
        return { lane: 'native', delivered: false, reason: result.reason }
      }
      deps.metrics.increment('deliveries')
      deps.metrics.increment('native')
      deps.log.info({ deliveryId, backend: backend.kind, kind: intent.kind }, 'delivery.native')
      return { lane: 'native', delivered: true }
    },
  }
}
