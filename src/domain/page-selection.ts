// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Page snapshot facts and the one rule for choosing a delivery page.
 *
 * A page receives a delivery only while it holds an SSE stream and has
 * reported within the idle window. Focus wins over recency; the page id
 * breaks ties so the choice is deterministic for a given snapshot.
 *
 * Two clocks are kept apart: `lastSeenMs` is liveness and decides delivery,
 * `attentionMs` is the last user-driven report and decides silence.
 */

import { LIMITS, type PagePermission } from '../shared/contract.ts'

/** The page facts delivery and silence decisions need. */
export interface DeliveryPage {
  readonly pageId: string
  readonly focused: boolean
  readonly sessionId: string | null
  readonly lastSeenMs: number
  /**
   * Last user-driven report. `undefined` is an older page snapshot and falls
   * back to `lastSeenMs`; `null` means no attention report has arrived yet.
   */
  readonly attentionMs?: number | null
  readonly streams: number
  /** Missing means an older page report; treat it as browser-capable. */
  readonly permission?: PagePermission
  /** False when the page's browser/firefox setup cannot deliver. */
  readonly browserReady?: boolean
}

/** Elapsed time clamped at zero, so a clock jump cannot look like the future. */
export function ageMs(lastSeenMs: number, now: number): number {
  return Math.max(0, now - lastSeenMs)
}

/** Whether the page reported inside the presence window (transport liveness). */
export function isLive(page: DeliveryPage, now: number): boolean {
  return ageMs(page.lastSeenMs, now) <= LIMITS.pageIdleMs
}

/** Whether a page is attached, allowed to notify, and fresh enough. */
export function isDeliverable(page: DeliveryPage, now: number): boolean {
  const permitted = page.permission === undefined || page.permission === 'granted'
  const ready = page.browserReady !== false
  return permitted && ready && page.streams > 0 && isLive(page, now)
}

/** Whether a page is fresh enough to make a silence decision. */
export function isFresh(page: DeliveryPage, now: number): boolean {
  if (page.streams <= 0) return false
  // Missing attention is an older snapshot; it never means "the user just
  // looked". A null attention is a page known not to have reported one yet.
  const attention = page.attentionMs === undefined ? page.lastSeenMs : page.attentionMs
  return attention !== null && ageMs(attention, now) <= LIMITS.pageFreshMs
}

function isBetter(candidate: DeliveryPage, current: DeliveryPage): boolean {
  if (candidate.focused !== current.focused) return candidate.focused
  if (candidate.lastSeenMs !== current.lastSeenMs) return candidate.lastSeenMs > current.lastSeenMs
  return candidate.pageId < current.pageId
}

/**
 * Why no page can take a delivery, for diagnostics.
 *
 * Only pages holding a stream are considered: a page that is closed is
 * `no-page`, not a broken one.
 */
export type PageRefusal = 'no-page' | 'permission' | 'browser-ready' | 'page-idle'

/** The first reason no attached page is deliverable. */
export function deliveryRefusal(pages: readonly DeliveryPage[]): PageRefusal {
  const attached = pages.filter((page) => page.streams > 0)
  if (attached.length === 0) return 'no-page'
  if (attached.every((page) => page.permission !== undefined && page.permission !== 'granted')) {
    return 'permission'
  }
  if (attached.every((page) => page.browserReady === false)) return 'browser-ready'
  return 'page-idle'
}

/**
 * The page a click command goes to, or `undefined` when none is attached.
 *
 * A click only needs a live SSE stream: permission and freshness describe
 * whether a page can *display a browser notification*, not whether it can
 * receive a navigate command. Keeping the two decisions apart is what lets a
 * denied-permission or long-idle page still switch to the clicked session.
 */
export function pickAttachedPage(pages: readonly DeliveryPage[]): DeliveryPage | undefined {
  let best: DeliveryPage | undefined
  for (const page of pages) {
    if (page.streams <= 0) continue
    if (best === undefined || isBetter(page, best)) best = page
  }
  return best
}

/**
 * The page a delivery goes to, or `undefined` when none is attached.
 *
 * Focused pages beat unfocused ones even when an unfocused page reported
 * more recently: the user is looking at the focused one.
 */
export function pickDeliveryPage(
  pages: readonly DeliveryPage[],
  now: number,
): DeliveryPage | undefined {
  let best: DeliveryPage | undefined
  for (const page of pages) {
    if (!isDeliverable(page, now)) continue
    if (best === undefined || isBetter(page, best)) best = page
  }
  return best
}
