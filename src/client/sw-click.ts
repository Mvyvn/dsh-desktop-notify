// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The click orchestration behind `notificationclick`.
 *
 * The service worker itself is a thin binding: this module owns the decision
 * order (focus an existing window, otherwise open the deep link), the ack
 * report, and the duplicate-dispatch guard, with every browser capability
 * injected so the order can be tested without a worker.
 */

import type { AckReport, AckResult, ClickEntry } from '../shared/contract.ts'
import { asClickId, asDeliveryId } from '../shared/ids.ts'
import { type ClickTarget, decodeTarget } from '../shared/target.ts'
import type { NavigateMessage, SwNotificationClickEvent, SwWindowClient } from './sw-types.ts'

/** Browser surface the worker binds; `service-worker.ts` is the only consumer. */
export interface NotificationClickPort {
  matchAllWindows(): Promise<readonly SwWindowClient[]>
  focusWindow(window: SwWindowClient): Promise<boolean>
  postMessage(window: SwWindowClient, message: NavigateMessage): void
  openWindow(url: string): Promise<unknown>
  postAck(report: AckReport): Promise<void>
  now(): number
}

/** Entrance recorded for every ack this module sends. */
const ENTRY: ClickEntry = 'browser-sw'

/** Tags this plugin owns; another plugin's notification in the shared `/` scope is ignored. */
const TAG_PREFIX = 'ddn:'

/**
 * How long a click id stays remembered. A notification can only be clicked
 * once, so this only absorbs a replayed dispatch while the worker is alive;
 * the host dedupes `click.completed` by click id independently.
 */
const CLICK_DEDUPE_MS = 60_000

/** Bound for the remembered click ids; evicts the oldest first. */
const TRACKED_CLICKS_MAX = 32

const handledClicks = new Map<string, number>()

/** Narrow `notification.data`; anything unexpected is not a click this plugin owns. */
function parseClickData(value: unknown): {
  readonly deliveryId: string
  readonly clickId: string
  readonly wireTarget: string
  readonly target: ClickTarget
  readonly deepLink: URL
} | null {
  if (typeof value !== 'object' || value === null) return null
  const data = value as Record<string, unknown>
  const deliveryId = data.deliveryId
  const clickId = data.clickId
  const wireTarget = data.target
  const deepLink = data.deepLink
  if (typeof deliveryId !== 'string' || asDeliveryId(deliveryId) === null) return null
  if (typeof clickId !== 'string' || asClickId(clickId) === null) return null
  if (typeof wireTarget !== 'string') return null
  if (typeof deepLink !== 'string') return null
  const target = decodeTarget(wireTarget)
  if (target === null) return null
  let url: URL
  try {
    url = new URL(deepLink)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return { deliveryId, clickId, wireTarget, target, deepLink: url }
}

/**
 * Claim one click id for this worker lifetime.
 *
 * Returns false when the same id was handled less than {@link CLICK_DEDUPE_MS}
 * ago, so a replayed event cannot open a second window or navigate twice.
 */
function claimClick(clickId: string, nowMs: number): boolean {
  const handledAt = handledClicks.get(clickId)
  if (handledAt !== undefined) {
    if (nowMs - handledAt < CLICK_DEDUPE_MS) return false
    handledClicks.delete(clickId)
  }
  if (handledClicks.size >= TRACKED_CLICKS_MAX) {
    const oldest = handledClicks.keys().next().value
    if (oldest !== undefined) handledClicks.delete(oldest)
  }
  handledClicks.set(clickId, nowMs)
  return true
}

/** Whether `window` is served from `origin`; a window with an unparsable URL is not. */
function isAtOrigin(window: SwWindowClient, origin: string): boolean {
  try {
    return new URL(window.url).origin === origin
  } catch {
    return false
  }
}

/**
 * Prefer an already focused window on the delivery's origin, then the first
 * same-origin window. The click must never land on another origin: a DSH page
 * from a second process (another port) shares the notification origin only by
 * accident, and focusing it would open the target on the wrong instance.
 */
async function pickWindow(
  port: NotificationClickPort,
  deepLink: URL,
): Promise<SwWindowClient | undefined> {
  // A rejected matchAll leaves no window list to choose from; opening the deep
  // link is the only way left for the click to reach the target.
  const windows = await port.matchAllWindows().catch((): readonly SwWindowClient[] => [])
  const sameOrigin = windows.filter((window) => isAtOrigin(window, deepLink.origin))
  return sameOrigin.find((window) => window.focused) ?? sameOrigin[0]
}

/** Ack is diagnostic: a failed POST must not undo a click that already reached the user. */
async function reportClick(port: NotificationClickPort, report: AckReport): Promise<void> {
  try {
    await port.postAck(report)
  } catch {
    return
  }
}

function ackReport(
  data: { readonly clickId: string; readonly deliveryId: string; readonly target: ClickTarget },
  result: AckResult,
): AckReport {
  return {
    clickId: data.clickId,
    deliveryId: data.deliveryId,
    entry: ENTRY,
    result,
    detail: data.target.kind,
  }
}

/**
 * Handle one `notificationclick`.
 *
 * The worker only acks outcomes it observed itself: a failed handoff or the
 * no-window/openWindow path. When a window accepted the message, the page owns
 * the ack because only it can observe `openSession`; a second ack under the
 * same click id would be ignored by the host and would record the worker's
 * delivery as the final navigation result.
 */
export async function handleNotificationClick(
  port: NotificationClickPort,
  event: SwNotificationClickEvent,
): Promise<void> {
  const data = parseClickData(event.notification.data)
  if (data === null || !event.notification.tag.startsWith(TAG_PREFIX)) return
  event.notification.close()
  if (!claimClick(data.clickId, port.now())) return
  if (data.target.kind === 'none') return

  const window = await pickWindow(port, data.deepLink)
  if (window !== undefined) {
    await port.focusWindow(window).catch(() => false)
    // The page must still learn the target when focus was refused: the click
    // already happened, and the page can at least select the session.
    try {
      port.postMessage(window, {
        type: 'ddn:navigate',
        clickId: data.clickId,
        deliveryId: data.deliveryId,
        target: data.wireTarget,
      })
    } catch {
      await reportClick(port, ackReport(data, 'focus-failed'))
    }
    return
  }

  try {
    await port.openWindow(data.deepLink.href)
    await reportClick(port, ackReport(data, 'no-window'))
  } catch {
    await reportClick(port, ackReport(data, 'open-failed'))
  }
}
