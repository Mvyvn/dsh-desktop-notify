// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Authenticated deep links for the web runtime.
 *
 * DSH publishes a process-lifetime entry URL carrying its startup token via
 * `webserver/entry-url`. A plugin that activates after the web app has already
 * emitted that event cannot hear it, so the same credential is also captured
 * from the first root request that still carries `?token=` (the browser's
 * exchange of the printed URL for a cookie). Both paths keep the URL in memory
 * only and append the notification target as a fragment.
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
  private source: 'event' | 'request' | undefined
  private readonly origin: () => string

  /** @param origin - current server origin; may throw before the listener binds. */
  constructor(origin: () => string) {
    this.origin = origin
  }

  /** Keep the first same-origin entry published for this server. */
  capture(baseUrl: string, entries: readonly EntryUrl[]): void {
    if (this.source === 'event') return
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
      this.source = 'event'
      return
    }
  }

  /**
   * Keep the credential from the browser's root-token exchange.
   *
   * This is the fallback for a plugin activated after the web app published
   * its entry URL. Only a root GET carrying the process token qualifies;
   * ordinary page traffic and non-root paths are ignored. The authoritative
   * `webserver/entry-url` event may still replace this provisional value.
   */
  captureRequest(raw: string, method: string | undefined = 'GET'): void {
    if (this.source !== undefined || method !== 'GET') return
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    if (url.pathname !== '/' || !url.searchParams.has('token')) return
    if (url.username !== '' || url.password !== '') return
    this.captured = url.toString()
    this.source = 'request'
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
    this.source = undefined
  }
}
