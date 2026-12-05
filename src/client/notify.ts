// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Presenting one delivery as a browser notification.
 *
 * The page shows the notification through the worker registration so the click
 * is delivered to `notificationclick` even when the page is gone. This module
 * only decides whether the browser is allowed to show anything and packs the
 * click data; the host owns the text.
 */

import type { Delivery } from '../shared/contract.ts'
import { makeClickId } from '../shared/ids.ts'
import { encodeTarget } from '../shared/target.ts'
import type { NotificationClickData } from './sw-types.ts'

/** Why a delivery produced no system notification. */
export type ShowFailure = 'permission-denied' | 'permission-default' | 'unsupported' | 'show-failed'

/** Outcome of one presentation attempt. */
export type ShowResult =
  | { readonly shown: true }
  | { readonly shown: false; readonly reason: ShowFailure }

/**
 * The options this plugin sets.
 *
 * TS 7.1's DOM library omits `renotify` from `NotificationOptions` although
 * the Notification API defines it on the same dictionary, so the shape is
 * declared here; a real `ServiceWorkerRegistration` still satisfies
 * {@link NotificationRegistration}.
 */
export interface ShowNotificationOptions {
  readonly body: string
  readonly tag: string
  readonly data: NotificationClickData
  readonly renotify: boolean
}

/** The slice of `ServiceWorkerRegistration` used here. */
export interface NotificationRegistration {
  showNotification(title: string, options: ShowNotificationOptions): Promise<void>
}

type Permission = 'granted' | 'denied' | 'default' | 'unsupported'

function permission(): Permission {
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

function failureOf(state: Exclude<Permission, 'granted'>): ShowFailure {
  switch (state) {
    case 'denied':
      return 'permission-denied'
    case 'default':
      return 'permission-default'
    case 'unsupported':
      return 'unsupported'
  }
}

/**
 * Show one delivery, or report why the browser would not.
 *
 * Permission is read, never requested: a browser prompt needs a user gesture
 * and this runs from the delivery stream. A delivery is refused before the
 * notification API is touched, so callers can surface the reason without
 * guarding the call themselves.
 */
export async function showDelivery(
  registration: NotificationRegistration,
  delivery: Delivery,
): Promise<ShowResult> {
  const state = permission()
  if (state !== 'granted') return { shown: false, reason: failureOf(state) }

  const data: NotificationClickData = {
    deliveryId: delivery.deliveryId,
    clickId: makeClickId(),
    target: encodeTarget(delivery.target),
    deepLink: delivery.deepLink,
  }
  try {
    await registration.showNotification(delivery.title, {
      // The host truncates in Unicode code points; cutting again here would
      // re-measure already-shortened text and could split a surrogate pair.
      body: delivery.body,
      // The host owns the tag (`ddn:<deliveryId>`), so a re-sent delivery
      // replaces the same system notification instead of stacking.
      tag: delivery.tag,
      data,
      renotify: false,
    })
    return { shown: true }
  } catch {
    return { shown: false, reason: 'show-failed' }
  }
}
