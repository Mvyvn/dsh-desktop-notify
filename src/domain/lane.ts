// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Lane selection: one notification produces exactly one channel.
 *
 * Silence wins over both channels. The desktop runtime has no service worker
 * and hides instead of closing its window, so a hidden page is still attached
 * and cannot be trusted as "in front"; desktop notifications always use the
 * native channel. On web, an attached page means the browser channel.
 */

import type { Runtime } from '../shared/contract.ts'
import { type DeliveryPage, pickDeliveryPage } from './page-selection.ts'
import { type SilenceMode, type SilenceReason, silenceReason } from './silence.ts'

/** The one channel a notification takes. */
export type Lane =
  | { readonly kind: 'browser'; readonly pageId: string }
  | { readonly kind: 'native' }
  | { readonly kind: 'silent'; readonly reason: SilenceReason }

/** Inputs of one lane decision. */
export interface LaneInput {
  readonly runtime: Runtime
  /** Session the notification belongs to. */
  readonly sessionId: string | null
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
    pages: input.pages,
    now: input.now,
  })
  if (reason !== null) return { kind: 'silent', reason }
  if (input.runtime === 'desktop' || !input.browser) return { kind: 'native' }
  const page = pickDeliveryPage(input.pages, input.now)
  return page === undefined ? { kind: 'native' } : { kind: 'browser', pageId: page.pageId }
}
