// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The page's presence report transport.
 *
 * The response is not only an acknowledgement: the host answers
 * `{ stream: 'reconnect' }` when it knows this page holds no delivery stream —
 * a host restart longer than the client's own three retries — and the page
 * then rebuilds the stream. That turns a dead connection into the page's
 * next scheduled report instead of a manual reload, and costs no extra request.
 */

import { CLIENT_HEADER, CLIENT_HEADER_VALUE, type PageReport } from '../shared/contract.ts'

/** Where a page reports presence. */
const REPORT_ENDPOINT = '/dnotify/pages/report'

/** Upper bound for an ordinary report; a keepalive report is not waited on. */
const REPORT_TIMEOUT_MS = 5_000

/** What one report achieved. */
export interface ReportResult {
  /** The host has no stream for this page and asks for one. */
  readonly reconnect: boolean
}

/** Options of one report. */
export interface ReportOptions {
  readonly keepalive?: boolean
  readonly fetchImpl?: typeof fetch
  readonly endpoint?: string
}

/** Narrow the host's answer; only an explicit request counts. */
export function reconnectRequested(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  return (body as { readonly stream?: unknown }).stream === 'reconnect'
}

/**
 * Post one presence report.
 *
 * Failures are values: a page that cannot report has nothing to retry here,
 * because the next keepalive tick asks again. The body is read only far enough
 * to see the reconnect request.
 */
export async function postPageReport(
  report: PageReport,
  options: ReportOptions = {},
): Promise<ReportResult> {
  const keepalive = options.keepalive === true
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  let response: Response
  try {
    response = await fetchImpl(options.endpoint ?? REPORT_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
      },
      credentials: 'same-origin',
      cache: 'no-store',
      keepalive,
      body: JSON.stringify(report),
      ...(keepalive ? {} : { signal: AbortSignal.timeout(REPORT_TIMEOUT_MS) }),
    })
  } catch {
    return { reconnect: false }
  }
  if (!response.ok) return { reconnect: false }
  // An unload report has no page left to reconnect, so its body is not read.
  if (keepalive) return { reconnect: false }
  try {
    return { reconnect: reconnectRequested(await response.json()) }
  } catch {
    return { reconnect: false }
  }
}
