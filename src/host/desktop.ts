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
    if (latest === undefined || page.lastSeenMs > latest.lastSeenMs) latest = page
  }
  return latest?.runtime ?? 'web'
}
