// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Page-level notifications.
 *
 * A notification created by the page keeps the click handler in the page, so
 * the click carries user activation and `window.focus()` can restore a
 * minimized Firefox window — `WindowClient.focus()` from the worker cannot.
 * This is the browser lane's primary path; the service-worker path remains a
 * fallback for an environment that cannot construct a page notification.
 */

import type { Delivery } from '../shared/contract.ts'
import { type ClickId, makeClickId } from '../shared/ids.ts'

/** Why a page notification was not created. */
export type PageNotificationFailure =
  | 'permission-denied'
  | 'permission-default'
  | 'unsupported'
  | 'show-failed'

/** Whether a failed page show means the page lane should step aside for now. */
export function pageLaneUnavailable(reason: PageNotificationFailure): boolean {
  return reason === 'show-failed' || reason === 'unsupported'
}

/** Result of one page-notification attempt. */
export type PageNotificationResult =
  | { readonly shown: true; readonly clickId: ClickId }
  | { readonly shown: false; readonly reason: PageNotificationFailure }

/** The slice of `Notification` this module drives. */
export interface NotificationLike {
  close(): void
  onclick: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
}

/** Constructor shape, injectable for tests. */
export type PageNotificationCtor = new (
  title: string,
  options: { readonly body: string; readonly tag: string; readonly silent: boolean },
) => NotificationLike

/** Permission source, injectable for tests. */
export type PermissionSource = () => 'granted' | 'denied' | 'default' | 'unsupported'

/** Options of the page notifier. */
export interface PageNotifierOptions {
  readonly ctor?: PageNotificationCtor
  readonly permission?: PermissionSource
  readonly focus: () => void
  readonly onActivate: (delivery: Delivery, clickId: ClickId) => void
  readonly maxActive?: number
}

/** The page-level notification port. */
export interface PageNotifier {
  show(delivery: Delivery): PageNotificationResult
  closeAll(): void
  readonly active: number
}

const DEFAULT_MAX_ACTIVE = 32

function defaultPermission(): ReturnType<PermissionSource> {
  if (typeof Notification === 'undefined') return 'unsupported'
  switch (Notification.permission) {
    case 'granted':
      return 'granted'
    case 'denied':
      return 'denied'
    default:
      return 'default'
  }
}

function failureFor(
  state: Exclude<ReturnType<PermissionSource>, 'granted'>,
): PageNotificationFailure {
  switch (state) {
    case 'denied':
      return 'permission-denied'
    case 'default':
      return 'permission-default'
    case 'unsupported':
      return 'unsupported'
  }
}

/** Create the page notifier for one page life. */
export function createPageNotifier(options: PageNotifierOptions): PageNotifier {
  const active = new Map<ClickId, NotificationLike>()
  const maxActive = options.maxActive ?? DEFAULT_MAX_ACTIVE
  const permission = options.permission ?? defaultPermission
  const ctor =
    options.ctor ??
    (typeof Notification === 'undefined'
      ? undefined
      : (Notification as unknown as PageNotificationCtor))

  const forget = (clickId: ClickId, notification: NotificationLike): void => {
    notification.onclick = null
    notification.onclose = null
    notification.onerror = null
    active.delete(clickId)
  }

  const closeAll = (): void => {
    for (const [clickId, notification] of active) {
      forget(clickId, notification)
      notification.close()
    }
    active.clear()
  }

  return {
    show(delivery) {
      const state = permission()
      if (state !== 'granted') return { shown: false, reason: failureFor(state) }
      if (ctor === undefined) return { shown: false, reason: 'unsupported' }
      let notification: NotificationLike
      const clickId = makeClickId()
      try {
        notification = new ctor(delivery.title, {
          body: delivery.body,
          tag: delivery.tag,
          // The platform's notification channel owns the sound: silent here
          // would mute the browser lane even when the user asked for the
          // system chime, and a custom sound is not part of this plugin.
          silent: false,
        })
      } catch {
        return { shown: false, reason: 'show-failed' }
      }

      if (active.size >= maxActive) {
        const oldest = active.entries().next()
        if (!oldest.done) {
          const [oldId, oldNotification] = oldest.value
          forget(oldId, oldNotification)
          oldNotification.close()
        }
      }
      active.set(clickId, notification)
      notification.onclick = () => {
        // Same order as the proven page-notification path: close the system
        // notification, then focus the page from its click task.
        forget(clickId, notification)
        notification.close()
        options.focus()
        options.onActivate(delivery, clickId)
      }
      notification.onclose = () => {
        forget(clickId, notification)
      }
      notification.onerror = () => {
        forget(clickId, notification)
      }
      return { shown: true, clickId }
    },
    closeAll,
    get active() {
      return active.size
    },
  }
}
