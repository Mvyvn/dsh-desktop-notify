// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The single writer of page presence.
 *
 * The browser half reports focus, visibility, session, and runtime; the SSE
 * transport attaches and detaches. Nothing else mutates these facts. A report
 * with an old sequence number is refused, a full table evicts an unattached
 * page before it refuses a live one, and pruning never removes a page that
 * still holds a stream.
 *
 * Presence and attention are two facts: every report proves the page is alive,
 * while only a user-driven report proves someone is looking at it.
 */

import { ageMs, type DeliveryPage, pickDeliveryPage } from '../domain/page-selection.ts'
import {
  LIMITS,
  type PagePermission,
  type PageReport,
  type PageVisibility,
  type Runtime,
} from '../shared/contract.ts'
import { isPageId, type PageId } from '../shared/ids.ts'

/** One page as the registry currently knows it. */
export interface PageState {
  readonly pageId: PageId
  readonly seq: number
  readonly focused: boolean
  readonly visibility: PageVisibility
  readonly sessionId: string | null
  readonly path: string
  readonly runtime: Runtime
  readonly permission: PagePermission
  readonly browserReady: boolean
  readonly lastSeenMs: number
  /** Last user-driven report; `null` until one arrives. A beat never moves it. */
  readonly attentionMs: number | null
  readonly streams: number
  /** Whether this page ever held a delivery stream. */
  readonly hasStreamed: boolean
}

interface MutablePage {
  pageId: PageId
  seq: number
  focused: boolean
  visibility: PageVisibility
  sessionId: string | null
  path: string
  runtime: Runtime
  permission: PagePermission
  browserReady: boolean
  lastSeenMs: number
  attentionMs: number | null
  streams: number
  hasStreamed: boolean
}

/** Outcome of one page report. */
export type ReportResult =
  | { readonly accepted: true; readonly inconsistent: boolean }
  | { readonly accepted: false; readonly reason: 'stale' | 'capacity' }

/** Options for a registry; `now` is injected so tests need no clock. */
export interface PageRegistryOptions {
  readonly now: () => number
  readonly maxPages?: number
  readonly idleMs?: number
}

/** Upper bound on remembered pages. */
export const PAGE_ID_LIMIT = LIMITS.pagesMax

/** In-memory page registry; one instance per plugin life. */
export class PageRegistry {
  private readonly pages = new Map<PageId, MutablePage>()
  private readonly now: () => number
  private readonly maxPages: number
  private readonly idleMs: number

  constructor(options: PageRegistryOptions) {
    this.now = options.now
    this.maxPages = options.maxPages ?? LIMITS.pagesMax
    this.idleMs = options.idleMs ?? LIMITS.pageIdleMs
  }

  /** Number of remembered pages, attached or not. */
  get size(): number {
    return this.pages.size
  }

  /** Record one report. */
  report(pageId: PageId, update: Omit<PageReport, 'pageId'>): ReportResult {
    const timestamp = this.now()
    const existing = this.pages.get(pageId)
    if (existing === undefined) {
      if (!this.makeRoom()) return { accepted: false, reason: 'capacity' }
      const inconsistent = update.focused && update.visibility !== 'visible'
      this.pages.set(pageId, {
        pageId,
        seq: update.seq,
        focused: update.focused && update.visibility === 'visible',
        visibility: update.visibility,
        sessionId: update.sessionId,
        path: update.path,
        runtime: update.runtime,
        permission: update.permission ?? 'granted',
        browserReady: update.browserReady ?? true,
        lastSeenMs: timestamp,
        // A first report that is only a liveness beat proves the page is
        // alive, not that someone looked at it.
        attentionMs: update.beat === true ? null : timestamp,
        streams: 0,
        hasStreamed: false,
      })
      return { accepted: true, inconsistent }
    }

    if (update.seq <= existing.seq) return { accepted: false, reason: 'stale' }
    const inconsistent = update.focused && update.visibility !== 'visible'
    existing.seq = update.seq
    existing.focused = update.focused && update.visibility === 'visible'
    existing.visibility = update.visibility
    existing.sessionId = update.sessionId
    existing.path = update.path
    existing.runtime = update.runtime
    existing.permission = update.permission ?? 'granted'
    existing.browserReady = update.browserReady ?? true
    existing.lastSeenMs = timestamp
    // A beat proves the page is alive, not that someone is looking at it.
    if (update.beat !== true) existing.attentionMs = timestamp
    return { accepted: true, inconsistent }
  }

  /** Add a stream; creates a placeholder page when the report raced the stream. */
  attach(pageId: PageId): boolean {
    const existing = this.pages.get(pageId)
    if (existing !== undefined) {
      existing.streams += 1
      existing.hasStreamed = true
      return true
    }
    if (!this.makeRoom()) return false
    const timestamp = this.now()
    this.pages.set(pageId, {
      pageId,
      seq: 0,
      focused: false,
      visibility: 'hidden',
      sessionId: null,
      path: '',
      runtime: 'web',
      permission: 'unsupported',
      browserReady: false,
      lastSeenMs: timestamp,
      // A stream alone says nothing about user attention; the first real
      // report fills this in.
      attentionMs: null,
      streams: 1,
      hasStreamed: true,
    })
    return true
  }

  /** Remove one stream, never going below zero. */
  detach(pageId: PageId): void {
    const existing = this.pages.get(pageId)
    if (existing === undefined) return
    existing.streams = Math.max(0, existing.streams - 1)
  }

  /** Read one page. */
  get(pageId: PageId): PageState | undefined {
    const page = this.pages.get(pageId)
    return page === undefined ? undefined : { ...page }
  }

  /** All pages, ordered by id so status output is stable. */
  snapshot(): readonly PageState[] {
    return [...this.pages.values()]
      .map((page) => ({ ...page }))
      .sort((left, right) => (left.pageId < right.pageId ? -1 : left.pageId > right.pageId ? 1 : 0))
  }

  /** The registry's view of the pages delivery may choose from. */
  deliveryPages(): readonly DeliveryPage[] {
    return [...this.pages.values()].map((page) => ({
      pageId: page.pageId,
      focused: page.focused,
      sessionId: page.sessionId,
      lastSeenMs: page.lastSeenMs,
      attentionMs: page.attentionMs,
      streams: page.streams,
      permission: page.permission,
      browserReady: page.browserReady,
    }))
  }

  /** Focused-first delivery page, or `undefined` when none is attached. */
  bestPage(): DeliveryPage | undefined {
    return pickDeliveryPage(this.deliveryPages(), this.now())
  }

  /** Drop disconnected pages whose last report is older than the idle window. */
  prune(): number {
    const timestamp = this.now()
    let removed = 0
    for (const [pageId, page] of this.pages) {
      if (page.streams === 0 && ageMs(page.lastSeenMs, timestamp) > this.idleMs) {
        this.pages.delete(pageId)
        removed += 1
      }
    }
    return removed
  }

  /**
   * Make room for one new page: prune first, then evict the least recent
   * unattached page. Live pages are never evicted; when every page is live the
   * caller is refused instead.
   */
  private makeRoom(): boolean {
    if (this.pages.size < this.maxPages) return true
    this.prune()
    if (this.pages.size < this.maxPages) return true
    let victim: MutablePage | undefined
    for (const page of this.pages.values()) {
      if (page.streams > 0) continue
      if (victim === undefined || page.lastSeenMs < victim.lastSeenMs) victim = page
    }
    if (victim === undefined) return false
    this.pages.delete(victim.pageId)
    return true
  }
}

/** Narrow a wire page id before it reaches the registry. */
export function parsePageId(value: string): PageId | null {
  return isPageId(value) ? value : null
}
