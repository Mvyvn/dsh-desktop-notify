// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Page presence reporting.
 *
 * Focus, blur, visibility, hash, and pagehide are the user-driven triggers. A
 * report carries a monotonically increasing sequence so the host can drop a
 * delayed focus over a newer blur; `pagehide` sends with `keepalive` so the
 * browser finishes the request while the page unloads.
 *
 * A quiet tab is also kept alive by the transport: each SSE keepalive comment
 * asks the page for a beat, and the page answers at most once per interval.
 * Without that refresh the host stops considering an idle page deliverable
 * after its presence window expires and silently falls back to the native
 * channel. A beat is not an interaction: it refreshes presence but never counts
 * as attention, so the silence policy still treats a page nobody touched as
 * unattended. Driving the beat from the keepalive rather than a timer keeps the
 * "no polling" rule: a page with no stream beats nothing.
 */

import {
  LIMITS,
  type PagePermission,
  type PageReport,
  type PageVisibility,
  type Runtime,
} from '../shared/contract.ts'

/** DOM surface used by presence; `Document` and `Window` satisfy it. */
export interface PresenceDocument {
  readonly visibilityState: string
  hasFocus(): boolean
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

/** Window surface used by presence. */
export interface PresenceWindow {
  addEventListener(type: 'focus' | 'blur' | 'hashchange' | 'pagehide', listener: () => void): void
  removeEventListener(
    type: 'focus' | 'blur' | 'hashchange' | 'pagehide',
    listener: () => void,
  ): void
}

/** Location surface used for the reported path. */
export interface PresenceLocation {
  readonly pathname: string
  readonly search: string
  readonly hash: string
}

/** Options for one page's presence reporter. */
export interface PresenceOptions {
  readonly pageId: string
  readonly runtime: Runtime
  readonly document: PresenceDocument
  readonly window: PresenceWindow
  readonly location: PresenceLocation
  readonly getSessionId: () => string | null
  readonly getPermission?: () => PagePermission
  readonly getBrowserReady?: () => boolean
  /** Minimum gap between transport-driven beats; `0` disables them. */
  readonly beatAfterMs?: number
  /** Clock seam for tests; the page uses the real one. */
  readonly now?: () => number
  readonly send: (report: PageReport, keepalive: boolean) => void
}

/** The running reporter. */
export interface Presence {
  dispose(): void
  reportNow(keepalive?: boolean): void
  /** One transport keepalive tick: beat when the last report is old enough. */
  pulse(): void
  readonly seq: number
}

const PATH_MAX = 2048

/** Read the browser's notification permission for the presence report. */
export function readPagePermission(): PagePermission {
  if (typeof Notification === 'undefined') return 'unsupported'
  switch (Notification.permission) {
    case 'granted':
      return 'granted'
    case 'denied':
      return 'denied'
    default:
      return 'default'
  }
}

/**
 * Wire one page's DOM events to reports.
 *
 * The caller owns the page id and the session source; this function only
 * translates DOM state, so it stays testable without a browser.
 */
export function createPresence(options: PresenceOptions): Presence {
  const { document, window, location } = options
  const beatAfterMs = options.beatAfterMs ?? LIMITS.presenceBeatMs
  const now = options.now ?? Date.now
  let seq = 0
  let disposed = false
  let lastReportMs = 0

  const report = (keepalive: boolean, forcedHidden: boolean, beat: boolean): void => {
    if (disposed) return
    const visibility: PageVisibility =
      forcedHidden || document.visibilityState !== 'visible' ? 'hidden' : 'visible'
    const focused = visibility === 'visible' && document.hasFocus()
    seq += 1
    lastReportMs = now()
    const path = `${location.pathname}${location.search}${location.hash}`.slice(0, PATH_MAX)
    options.send(
      {
        pageId: options.pageId,
        seq,
        focused,
        visibility,
        sessionId: options.getSessionId(),
        path,
        runtime: options.runtime,
        permission: options.getPermission?.() ?? readPagePermission(),
        browserReady: options.getBrowserReady?.() ?? true,
        ...(beat ? { beat: true } : {}),
      },
      keepalive,
    )
  }

  const onFocus = (): void => {
    report(false, false, false)
  }
  const onBlur = (): void => {
    report(false, false, false)
  }
  const onVisibility = (): void => {
    report(false, false, false)
  }
  const onHash = (): void => {
    report(false, false, false)
  }
  const onPageHide = (): void => {
    report(true, true, false)
  }

  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onBlur)
  window.addEventListener('hashchange', onHash)
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', onVisibility)

  return {
    dispose() {
      if (disposed) return
      disposed = true
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibility)
    },
    reportNow(keepalive = false) {
      report(keepalive, false, false)
    },
    pulse() {
      if (disposed || !Number.isFinite(beatAfterMs) || beatAfterMs <= 0) return
      if (lastReportMs === 0 || now() - lastReportMs < beatAfterMs) return
      report(false, false, true)
    },
    get seq() {
      return seq
    },
  }
}
