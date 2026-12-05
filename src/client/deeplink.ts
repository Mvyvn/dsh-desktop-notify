// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The notification fragment (`#dsh-notify=...`) on a DSH page.
 *
 * The host builds the link; the page only decodes the target once at startup
 * and removes its own key. Other fragment parameters are preserved because a
 * future shell may use the fragment for routing.
 */

import { type ClickTarget, decodeTarget } from '../shared/target.ts'

/** Fragment key the host appends. */
export const DEEP_LINK_KEY = 'dsh-notify'

/** Read and decode the target, or `null` when the fragment has none. */
export function readDeepLink(hash: string): ClickTarget | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (raw.length === 0) return null
  const value = new URLSearchParams(raw).get(DEEP_LINK_KEY)
  return value === null ? null : decodeTarget(value)
}

/** Remove only the plugin key, keeping the rest of the fragment. */
export function withoutDeepLink(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  const params = new URLSearchParams(raw)
  if (!params.has(DEEP_LINK_KEY)) return hash
  params.delete(DEEP_LINK_KEY)
  const rest = params.toString()
  return rest.length === 0 ? '' : `#${rest}`
}
