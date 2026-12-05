// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Click planning: target plus current pages decide one of four mutually
 * exclusive actions. The browser and native entrances share this function so
 * "a page is open" and "a page gets a delivery and nothing else" cannot drift
 * apart.
 */

import type { ClickTarget } from '../shared/target.ts'
import { type DeliveryPage, pickDeliveryPage } from './page-selection.ts'

/** What a click handler should do next. */
export type ActivationPlan =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'deliver'; readonly pageId: string }
  | { readonly kind: 'open-deep-link' }
  | { readonly kind: 'open-url'; readonly url: string }

/**
 * Plan one activation.
 *
 * A `session` or built-in-page target is delivered to an attached page when
 * one exists; otherwise the host opens the target's deep link. A `url` target
 * always opens externally: it never becomes a DSH page. `none` does nothing.
 */
export function planActivation(
  target: ClickTarget,
  pages: readonly DeliveryPage[],
  now: number,
): ActivationPlan {
  switch (target.kind) {
    case 'none':
      return { kind: 'ignore' }
    case 'url':
      return { kind: 'open-url', url: target.url }
    case 'session':
    case 'page': {
      const page = pickDeliveryPage(pages, now)
      return page === undefined
        ? { kind: 'open-deep-link' }
        : { kind: 'deliver', pageId: page.pageId }
    }
  }
}
