// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Report dsh-market's upgrade count to the host startup brief.
 *
 * The market API is same-origin and cookie-authenticated, so only the page can
 * read it. The page is also the earliest trigger: this request starts the
 * market's own update check, and the host waits for the answer instead of
 * racing it. A failed check reports `null` so the host stops waiting.
 */

import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from '../shared/contract.ts'

const MARKET_SUMMARY = '/dsh-market/api/v1/updates/summary'
const STARTUP_REPORT = '/dnotify/startup-report'

/**
 * Total market budget, shorter than the host's market window.
 *
 * A cold cache runs a full update check, so one attempt needs several seconds.
 * Both attempts share this budget; an answer that lands after the host has
 * sent the brief cannot change it and is not worth the request.
 */
const MARKET_BUDGET_MS = 7_000

/** A market route that mounts after the page deserves one retry. */
const RETRY_DELAY_MS = 300

/** POST timeout; the host route answers with a fixed small body. */
const REPORT_TIMEOUT_MS = 3_000

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** One attempt; `null` when the market cannot answer within the budget. */
async function readMarket(timeoutMs: number): Promise<number | null> {
  try {
    const response = await fetch(MARKET_SUMMARY, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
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

/** Read the count, retrying a fast failure once. */
async function marketUpdatable(): Promise<number | null> {
  const deadline = Date.now() + MARKET_BUDGET_MS
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    const count = await readMarket(remaining)
    if (count !== null) return count
    if (attempt === 0) {
      const wait = Math.min(RETRY_DELAY_MS, deadline - Date.now())
      if (wait > 0) await delay(wait)
    }
  }
  return null
}

/** Send one startup report; failures are intentionally silent. */
async function sendReport(): Promise<void> {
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
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    })
  } catch {
    // The host may be an older version without the route; nothing to retry.
  }
}

let pending: Promise<void> | null = null

/**
 * Report once per page load, sharing one request.
 *
 * The page reports on load and again on a later stream hello, which is how a
 * host restart reaches it. Concurrent calls share one market read, so the
 * hello that follows the load adds no second check.
 */
export function reportStartup(): Promise<void> {
  pending ??= sendReport().finally(() => {
    pending = null
  })
  return pending
}
