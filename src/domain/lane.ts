// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Lane selection: one notification produces exactly one channel.
 *
 * Silence wins over both channels. On web, an attached page means the browser
 * channel. On desktop, an attached page also receives a page-level
 * Notification: Electron shows it through the OS, the click stays in the page,
 * and the page can switch the session without opening a browser tab. Native is
 * the fallback for a desktop shell with no attached page, or one whose window
 * stopped reporting.
 */

import type { Runtime } from '../shared/contract.ts'
import {
  type DeliveryPage,
  deliveryRefusal,
  isLive,
  pickAttachedPage,
  pickDeliveryPage,
} from './page-selection.ts'
import { type SilenceMode, type SilenceReason, silenceReason } from './silence.ts'

/** The one channel a notification takes. */
export type Lane =
  | { readonly kind: 'browser'; readonly pageId: string }
  | { readonly kind: 'native'; readonly reason: NativeReason }
  | { readonly kind: 'silent'; readonly reason: SilenceReason }

/** Why a notification took the native channel. */
export type NativeReason =
  | 'browser-disabled'
  | 'no-page'
  | 'page-idle'
  | 'permission'
  | 'browser-ready'
  | 'desktop-no-page'

/** Inputs of one lane decision. */
export interface LaneInput {
  readonly runtime: Runtime
  /** Session the notification belongs to. */
  readonly sessionId: string | null
  /** Additional sessions that may silence; the external API can pass several. */
  readonly sessionIds?: readonly string[]
  readonly mode: SilenceMode
  /** Whether an attached page may receive a browser notification. */
  readonly browser: boolean
  readonly pages: readonly DeliveryPage[]
  readonly now: number
}

/** Decide the channel for one notification. */
export function decideLane(input: LaneInput): Lane {
  const reason = silenceReason({
    mode: input.mode,
    sessionId: input.sessionId,
    ...(input.sessionIds === undefined ? {} : { sessionIds: input.sessionIds }),
    pages: input.pages,
    now: input.now,
  })
  if (reason !== null) return { kind: 'silent', reason }
  if (!input.browser) return { kind: 'native', reason: 'browser-disabled' }
  if (input.runtime === 'desktop') {
    const attached = pickAttachedPage(input.pages)
    if (attached === undefined) return { kind: 'native', reason: 'desktop-no-page' }
    // Electron shows page notifications without a permission gate, but a page
    // that stopped reporting is a frozen window: writing into its stream would
    // lose the notification, so the native entrance takes it instead.
    return isLive(attached, input.now)
      ? { kind: 'browser', pageId: attached.pageId }
      : { kind: 'native', reason: 'page-idle' }
  }
  const page = pickDeliveryPage(input.pages, input.now)
  return page === undefined
    ? { kind: 'native', reason: deliveryRefusal(input.pages) }
    : { kind: 'browser', pageId: page.pageId }
}
