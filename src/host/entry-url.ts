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

/**
 * Candidates whose responses may still be in flight.
 *
 * One slot would let a single slow or rejected `?token=` request hide the real
 * exchange that arrives while it is pending; the set is small because only the
 * request/response window matters.
 */
const MAX_PENDING = 4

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
  /** Candidates seen on the wire whose responses have not finished yet. */
  private readonly pending = new Set<string>()
  private readonly origin: () => string
  private readonly collect: (() => readonly EntryUrl[]) | undefined

  /**
   * @param origin - current server origin; may throw before the listener binds.
   * @param collect - asks the host to collect entry URLs again; used when this
   * capture holds none because the startup announcement was missed.
   */
  constructor(origin: () => string, collect?: () => readonly EntryUrl[]) {
    this.origin = origin
    this.collect = collect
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
      this.pending.clear()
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
   * on its own. Several candidates may be in flight at once, so a rejected
   * request cannot hide the accepted one.
   */
  captureRequest(
    raw: string,
    method: string | undefined = 'GET',
    cookies: string | undefined = undefined,
  ): string | null {
    if (this.source !== undefined || method !== 'GET') return null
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
    const candidate = url.toString()
    if (this.pending.has(candidate)) return null
    // One slow or forged request must not hide the real exchange: keep a small
    // set and let the newest candidate evict the oldest when it is full.
    if (this.pending.size >= MAX_PENDING) {
      const oldest = this.pending.values().next().value
      if (oldest !== undefined) this.pending.delete(oldest)
    }
    this.pending.add(candidate)
    return candidate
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
    if (!this.pending.delete(candidate)) return
    if (statusCode < 200 || statusCode >= 400) return
    if (this.source !== undefined) return
    this.captured = candidate
    this.source = 'request'
  }

  /** Forget a candidate whose response ended without confirming it. */
  discard(candidate: string): void {
    this.pending.delete(candidate)
  }

  /** Whether a credential-bearing entry is held. */
  get available(): boolean {
    return this.captured !== undefined
  }

  /**
   * Ask the host for a current entry URL when this capture holds none.
   *
   * A plugin that activated after the web app announced its entry URL — a
   * reload, for example — never heard the event, so every deep link would fall
   * back to the bare origin and a browser without a session cookie would land
   * on the host's unauthorized page. Emitting the same collection event asks
   * the providers again; only the first usable same-origin entry is adopted,
   * and a provider failure leaves the bare-origin fallback in place.
   */
  private refresh(): void {
    if (this.captured !== undefined || this.collect === undefined) return
    let base: string
    let entries: readonly EntryUrl[]
    try {
      base = `${this.origin()}/`
      entries = this.collect()
    } catch {
      return
    }
    this.capture(base, entries)
  }

  /** Build a deep link with the target attached. */
  deepLink(target: ClickTarget): string {
    this.refresh()
    const base = this.captured ?? `${this.origin()}/`
    return buildDeepLink(base, target)
  }

  /**
   * Build a deep link that never carries the entry credential.
   *
   * Use this for a consumer that is already authenticated — a page holding a
   * delivery stream, or a navigation command for one. The credential only
   * exists to mint a session for a browser tab that has none; once a cookie is
   * present it is pure exposure in history and page memory.
   */
  pageDeepLink(target: ClickTarget): string {
    return buildDeepLink(`${this.origin()}/`, target)
  }

  /** Drop the captured credential, for disposal and tests. */
  reset(): void {
    this.captured = undefined
    this.source = undefined
    this.pending.clear()
  }
}
