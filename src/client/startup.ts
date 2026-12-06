// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Report dsh-market's upgrade count to the host startup brief.
 *
 * The market API is same-origin and cookie-authenticated, so only the page can
 * read it. A missing or failed market reports `null` and the host omits the
 * upgrade clause.
 */

import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from '../shared/contract.ts'

const MARKET_SUMMARY = '/dsh-market/api/v1/updates/summary'
const STARTUP_REPORT = '/dnotify/startup-report'

async function marketUpdatable(): Promise<number | null> {
  try {
    const response = await fetch(MARKET_SUMMARY, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) return null
    const value: unknown = await response.json()
    if (typeof value !== 'object' || value === null) return null
    const count = (value as { updatable?: unknown }).updatable
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null
  } catch {
    return null
  }
}

/** Send one startup report; failures are intentionally silent. */
export async function reportStartup(): Promise<void> {
  const updatable = await marketUpdatable()
  try {
    await fetch(STARTUP_REPORT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ updatable }),
      signal: AbortSignal.timeout(5_000),
    })
  } catch {
    // The host may be an older version without the route; nothing to retry.
  }
}
