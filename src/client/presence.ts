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
 *
 * Input is tracked the same cheap way: `keydown`, `pointerdown`, `wheel`, and
 * `scroll` only write one timestamp, and the next keepalive answer carries it
 * as an event report instead of a beat. Reading a long answer therefore keeps
 * the silence window open without a single extra request.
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

/** One DOM event presence listens to. */
type PresenceEvent =
  | 'focus'
  | 'blur'
  | 'hashchange'
  | 'pagehide'
  | 'keydown'
  | 'pointerdown'
  | 'wheel'
  | 'scroll'

/** Listener options presence uses; only passive and capture matter. */
interface PresenceListenerOptions {
  readonly passive?: boolean
  readonly capture?: boolean
}

/** Window surface used by presence. */
export interface PresenceWindow {
  addEventListener(
    type: PresenceEvent,
    listener: () => void,
    options?: PresenceListenerOptions,
  ): void
  removeEventListener(
    type: PresenceEvent,
    listener: () => void,
    options?: PresenceListenerOptions,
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
  /** True once this page has held a stream; lets a restarted host ask for one. */
  readonly getResume?: () => boolean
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
 * Wire the DOM events presence cares about; returns the remover.
 *
 * Kept apart from the report state machine so the event table reads as one
 * list: what wakes a report, what closes it, and what only means "still here".
 */
function wireEvents(
  targets: { readonly document: PresenceDocument; readonly window: PresenceWindow },
  handlers: {
    readonly reportState: () => void
    readonly onPageHide: () => void
    readonly onActivity: () => void
  },
): () => void {
  const { document, window } = targets
  const { reportState, onPageHide, onActivity } = handlers
  window.addEventListener('focus', reportState)
  window.addEventListener('blur', reportState)
  window.addEventListener('hashchange', reportState)
  window.addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', reportState)
  window.addEventListener('keydown', onActivity)
  window.addEventListener('pointerdown', onActivity)
  window.addEventListener('wheel', onActivity, { passive: true })
  // Scroll does not bubble, so the capture phase is what sees it.
  window.addEventListener('scroll', onActivity, { passive: true, capture: true })

  return () => {
    window.removeEventListener('focus', reportState)
    window.removeEventListener('blur', reportState)
    window.removeEventListener('hashchange', reportState)
    window.removeEventListener('pagehide', onPageHide)
    document.removeEventListener('visibilitychange', reportState)
    window.removeEventListener('keydown', onActivity)
    window.removeEventListener('pointerdown', onActivity)
    window.removeEventListener('wheel', onActivity)
    window.removeEventListener('scroll', onActivity, { capture: true })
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
  /** Input arrived since the last report; cleared when one is sent. */
  let activityPending = false

  const report = (keepalive: boolean, forcedHidden: boolean, beat: boolean): void => {
    if (disposed) return
    const visibility: PageVisibility =
      forcedHidden || document.visibilityState !== 'visible' ? 'hidden' : 'visible'
    const focused = visibility === 'visible' && document.hasFocus()
    seq += 1
    lastReportMs = now()
    if (!beat) activityPending = false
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
        ...(options.getResume?.() === true ? { resume: true } : {}),
        ...(beat ? { beat: true } : {}),
      },
      keepalive,
    )
  }

  const unwire = wireEvents(
    { document, window },
    {
      reportState: () => {
        report(false, false, false)
      },
      onPageHide: () => {
        report(true, true, false)
      },
      /** Input only sets a flag: no DOM reads, no request per event. */
      onActivity: () => {
        activityPending = true
      },
    },
  )

  return {
    dispose() {
      if (disposed) return
      disposed = true
      unwire()
    },
    reportNow(keepalive = false) {
      report(keepalive, false, false)
    },
    pulse() {
      if (disposed || !Number.isFinite(beatAfterMs) || beatAfterMs <= 0) return
      if (lastReportMs === 0 || now() - lastReportMs < beatAfterMs) return
      // Input since the last report means the user is still here; carrying it
      // as an event report refreshes attention, a plain beat would not.
      const active = activityPending
      activityPending = false
      report(false, false, !active)
    },
    get seq() {
      return seq
    },
  }
}
