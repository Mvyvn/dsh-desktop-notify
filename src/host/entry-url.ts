// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Authenticated deep links for the web runtime.
 *
 * DSH publishes a process-lifetime entry URL carrying its startup token via
 * `webserver/entry-url`. A plugin that activates after the web app has already
 * emitted that event cannot hear it, so the same credential is also captured
 * from the first root request that still carries `?token=` (the browser's
 * exchange of the printed URL for a cookie).
 *
 * A request is not proof of authentication: anyone who can reach the listener
 * can send `/?token=garbage` before the token plugin rejects it. That request
 * is therefore only a candidate, and only when it carries no DSH session
 * cookie: a browser that is already authenticated gets a redirect for the same
 * forged URL without minting a new session, so it is not the exchange this
 * capture exists for. A candidate becomes the entry base after the response
 * finishes below 400. The `webserver/entry-url` event is authoritative and
 * replaces a candidate or a promoted value.
 *
 * The entry URL is a full access credential: it is never written to a log,
 * the ledger, a notification, or the status body.
 */

import { type ClickTarget, encodeTarget } from '../shared/target.ts'
import type { EntryUrl } from './dsh.ts'

/** Fragment key the browser half reads on startup. */
export const DEEP_LINK_KEY = 'dsh-notify'

/**
 * DSH's browser-session cookie, `dsh-auth-<hash>`.
 *
 * A request that already carries it is authenticated, so its `?token=` is not
 * being exchanged for a session. The name is an internal DSH detail; if it ever
 * changes, the capture falls back to the status-only rule, which still rejects
 * the unauthenticated case.
 */
const AUTH_COOKIE = /(?:^|;\s*)dsh-auth-[A-Za-z0-9_-]+=/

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
  /** Candidate seen on the wire whose response has not finished yet. */
  private pending: string | undefined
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
      this.pending = undefined
      return
    }
  }

  /**
   * Remember a root-token exchange as a candidate.
   *
   * Returns the candidate when it was accepted for confirmation, or `null`
   * when the request is not a credential exchange or a value is already held.
   * A request that already carries the DSH session cookie is not an exchange:
   * the host redirects it without minting a session, so a forged URL there must
   * not become the entry base. A browser whose cookie is stale is skipped the
   * same way; its deep links then fall back to the bare origin, which that
   * browser can still resolve. The caller must report the response outcome with
   * {@link confirm} or {@link discard}; a candidate never becomes the entry base
   * on its own.
   */
  captureRequest(
    raw: string,
    method: string | undefined = 'GET',
    cookies: string | undefined = undefined,
  ): string | null {
    if (this.source !== undefined || this.pending !== undefined || method !== 'GET') return null
    if (cookies !== undefined && AUTH_COOKIE.test(cookies)) return null
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return null
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.pathname !== '/' || !url.searchParams.has('token')) return null
    if (url.username !== '' || url.password !== '') return null
    this.pending = url.toString()
    return this.pending
  }

  /**
   * Promote a candidate once the host answered it successfully.
   *
   * The host's token plugin answers a valid exchange with a redirect and mints
   * the session cookie; a forged URL is rejected with 401. The request side
   * already excluded an authenticated browser, so a status below 400 here is
   * the accepted exchange.
   */
  confirm(candidate: string, statusCode: number): void {
    if (this.pending !== candidate) return
    this.pending = undefined
    if (statusCode < 200 || statusCode >= 400) return
    if (this.source !== undefined) return
    this.captured = candidate
    this.source = 'request'
  }

  /** Forget a candidate whose response ended without confirming it. */
  discard(candidate: string): void {
    if (this.pending === candidate) this.pending = undefined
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
    this.pending = undefined
  }
}
