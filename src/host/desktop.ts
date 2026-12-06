// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Desktop-runtime facts shared by the routes and the status snapshot.
 *
 * The runtime is inferred from the most recent page report: `dsh-app:` is the
 * Electron shell, http(s) is the web shell. No page means web, because a
 * desktop shell that has never opened a page cannot receive a delivery anyway.
 */

import type { Runtime } from '../shared/contract.ts'
import type { PageRegistry, PageState } from './page-registry.ts'

/** The scheme the DSH Desktop shell registers for raising its window. */
export const DESKTOP_OPEN_URL = 'dsh://open'

/** Runtime of the page that reported most recently. */
export function currentRuntime(registry: PageRegistry): Runtime {
  let latest: PageState | undefined
  for (const page of registry.snapshot()) {
    if (page.streams <= 0) continue
    if (latest === undefined || page.lastSeenMs > latest.lastSeenMs) latest = page
  }
  return latest?.runtime ?? 'web'
}

/**
 * Runtime implied by the host profile, when the profile service exists.
 *
 * The Desktop host runs the `desktop` profile even before a page reports, so
 * this is the only fact that keeps "no page yet" from being mistaken for the
 * web runtime. A missing service or a non-profile object yields `null` and the
 * page registry remains authoritative.
 */
export function runtimeFromProfile(value: unknown): Runtime | null {
  if (typeof value !== 'object' || value === null) return null
  const name = (value as { name?: unknown }).name
  return name === 'desktop' || name === 'web' ? name : null
}
