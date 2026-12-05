// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Authenticated deep links for the web runtime.
 *
 * DSH publishes a process-lifetime entry URL carrying its startup token via
 * `webserver/entry-url`. This module keeps the first same-origin entry in
 * memory only and appends the notification target as a fragment. When no
 * entry was captured it falls back to the bare origin; the page then reaches
 * DSH only if the browser already holds a cookie.
 *
 * The entry URL is a full access credential: it is never written to a log,
 * the ledger, a notification, or the status body.
 */

import { type ClickTarget, encodeTarget } from '../shared/target.ts'
import type { EntryUrl } from './dsh.ts'

/** Fragment key the browser half reads on startup. */
export const DEEP_LINK_KEY = 'dsh-notify'

/** Build one deep link on top of an absolute base URL. */
export function buildDeepLink(base: string, target: ClickTarget): string {
  const url = new URL(base)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new RangeError(`deep link base must be http(s): ${url.protocol}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new RangeError('deep link base must not carry credentials')
  }
  url.hash = `${DEEP_LINK_KEY}=${encodeURIComponent(encodeTarget(target))}`
  return url.toString()
}

/** Capture and reuse the process entry URL. */
export class EntryUrlCapture {
  private captured: string | undefined
  private readonly origin: () => string

  /** @param origin - current server origin; may throw before the listener binds. */
  constructor(origin: () => string) {
    this.origin = origin
  }

  /** Keep the first same-origin entry published for this server. */
  capture(baseUrl: string, entries: readonly EntryUrl[]): void {
    if (this.captured !== undefined) return
    let baseOrigin: string
    try {
      baseOrigin = new URL(baseUrl).origin
    } catch {
      return
    }
    for (const entry of entries) {
      let parsed: URL
      try {
        parsed = new URL(entry.url)
      } catch {
        continue
      }
      if (parsed.origin !== baseOrigin) continue
      if (parsed.username !== '' || parsed.password !== '') continue
      this.captured = entry.url
      return
    }
  }

  /** Whether a credential-bearing entry is held. */
  get available(): boolean {
    return this.captured !== undefined
  }

  /** Build a deep link with the target attached. */
  deepLink(target: ClickTarget): string {
    const base = this.captured ?? `${this.origin()}/`
    return buildDeepLink(base, target)
  }

  /** Drop the captured credential, for disposal and tests. */
  reset(): void {
    this.captured = undefined
  }
}
