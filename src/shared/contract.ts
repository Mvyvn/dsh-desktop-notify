// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The wire contract shared by the host, the browser half, and the tests.
 *
 * Types and limits only: no validation library and no IO, so the browser
 * bundle can import this module without pulling in the host toolchain. The
 * host owns runtime validation in `host/validation.ts`.
 */

import type { ClickTarget, TargetKind } from './target.ts'

/** Every endpoint lives under this prefix. */
export const ROUTE_PREFIX = '/dnotify'

/** Admission policy declared per route; there is no group default. */
export type RouteAuth = 'anonymous' | 'required' | 'deny'

/** HTTP method a route answers; `ANY` is the deny fallback. */
export type RouteMethod = 'GET' | 'POST' | 'ANY'

/** One row of the route table. */
export interface RouteSpec {
  readonly id: RouteId
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly method: RouteMethod
  readonly auth: RouteAuth
  /** The handler verifies an HMAC token from `?t=`. */
  readonly token: boolean
  /** The handler requires the `X-DDN-Client: 1` request header. */
  readonly clientHeader: boolean
}

/** Stable route identities; the status self-check enumerates them. */
export type RouteId =
  | 'sw'
  | 'events'
  | 'pages-report'
  | 'ack'
  | 'click'
  | 'activate'
  | 'status'
  | 'firefox-pref'
  | 'startup-report'
  | 'uninstall-windows'
  | 'fallback'

/**
 * The complete route table. The prefix row is registered last and catches
 * everything under `/dnotify` that no exact row named, so an unknown path is
 * rejected at admission instead of falling through to a handler.
 */
export const ROUTES = [
  {
    id: 'sw',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/sw.js`,
    method: 'GET',
    auth: 'anonymous',
    token: false,
    clientHeader: false,
  },
  {
    id: 'events',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/events`,
    method: 'GET',
    auth: 'required',
    token: false,
    clientHeader: true,
  },
  {
    id: 'pages-report',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/pages/report`,
    method: 'POST',
    auth: 'required',
    token: false,
    clientHeader: true,
  },
  {
    id: 'ack',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/ack`,
    method: 'POST',
    auth: 'required',
    token: false,
    clientHeader: true,
  },
  {
    id: 'click',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/click`,
    method: 'GET',
    auth: 'anonymous',
    token: true,
    clientHeader: false,
  },
  {
    id: 'activate',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/activate`,
    method: 'POST',
    auth: 'anonymous',
    token: true,
    clientHeader: false,
  },
  {
    id: 'status',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/status`,
    method: 'GET',
    auth: 'required',
    token: false,
    clientHeader: false,
  },
  {
    id: 'firefox-pref',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/firefox-pref`,
    method: 'POST',
    auth: 'required',
    token: false,
    clientHeader: true,
  },
  {
    id: 'startup-report',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/startup-report`,
    method: 'POST',
    auth: 'required',
    token: false,
    clientHeader: true,
  },

  {
    id: 'uninstall-windows',
    kind: 'exact',
    path: `${ROUTE_PREFIX}/uninstall-windows`,
    method: 'POST',
    auth: 'required',
    token: false,
    clientHeader: true,
  },
  {
    id: 'fallback',
    kind: 'prefix',
    path: ROUTE_PREFIX,
    method: 'ANY',
    auth: 'deny',
    token: false,
    clientHeader: false,
  },
] as const satisfies readonly RouteSpec[]

/** SSE event names the host may send. */
export const SSE_EVENTS = ['hello', 'deliver', 'navigate', 'bye'] as const

/** One SSE event name. */
export type SseEventName = (typeof SSE_EVENTS)[number]

/** Which shell a page reports itself from. */
export type Runtime = 'web' | 'desktop'

/** `document.visibilityState` as the protocol narrows it. */
export type PageVisibility = 'visible' | 'hidden'

/** Browser notification permission as the page reports it. */
export type PagePermission = 'granted' | 'denied' | 'default' | 'unsupported'

/** The delivery a browser page receives over SSE. */
export interface Delivery {
  readonly deliveryId: string
  readonly target: ClickTarget
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly createdAtMs: number
  readonly deepLink: string
}

/** First SSE frame on every connection. */
export interface HelloData {
  readonly pageId: string
  readonly serverTimeMs: number
  readonly deliverySeq: number
}

/** Last SSE frame before the host closes a replaced or shutting-down stream. */
export interface ByeData {
  readonly reason: 'replaced' | 'shutdown'
}

/** Payload of `POST /dnotify/pages/report`. */
export interface PageReport {
  readonly pageId: string
  readonly seq: number
  readonly focused: boolean
  readonly visibility: PageVisibility
  readonly sessionId: string | null
  readonly path: string
  readonly runtime: Runtime
  /** Optional for wire compatibility with pages that predate the field. */
  readonly permission?: PagePermission
  /** False when a Firefox page still needs the compatibility preference. */
  readonly browserReady?: boolean
  /**
   * True once this page has held a delivery stream in its lifetime.
   *
   * A plugin restart empties the host registry; without this bit a page that
   * was already open is indistinguishable from one that never connected, and
   * the host would not ask it to rebuild the stream.
   */
  readonly resume?: boolean
  /**
   * True for a liveness beat rather than a user event.
   *
   * Both kinds refresh the page's presence, so a quiet tab keeps receiving
   * deliveries. Only a user event counts as attention, so the silence policy
   * still treats a page nobody touched as unattended.
   */
  readonly beat?: boolean
}

/** Body of a successful page report; 200 even when the update is refused as stale. */
export interface PageReportResponse {
  readonly accepted: boolean
  readonly reason?: 'stale' | 'capacity'
  /**
   * `reconnect` means the host has no delivery stream for this page, so the
   * page rebuilds it. The client's own retries cover a short host restart; a
   * longer gap is only visible from the host side, and the next report is the
   * cheapest place to say so.
   */
  readonly stream?: 'reconnect'
}

/** Result a click handler reports after trying to reach its target. */
export const ACK_RESULTS = [
  'navigated',
  'focus-failed',
  'not-ready',
  'no-window',
  'open-failed',
] as const

/** One click outcome. */
export type AckResult = (typeof ACK_RESULTS)[number]

/** Which entrance observed the click. */
export type ClickEntry = 'browser-sw' | 'browser-page' | 'http' | 'protocol' | 'desktop'

/** Payload of `POST /dnotify/ack`. */
export interface AckReport {
  readonly clickId: string
  readonly deliveryId: string
  readonly entry: ClickEntry
  readonly result: AckResult
  readonly detail?: string
}

/**
 * A click whose only job is to select the target in an open page: no second
 * notification is shown for it.
 */
export interface NavigateCommand {
  readonly clickId: string
  readonly target: ClickTarget
  readonly deepLink: string
  readonly atMs: number
}

/** One page's runtime facts in `/status`. */
export interface PageStatus {
  readonly pageId: string
  readonly focused: boolean
  readonly sessionId: string | null
  readonly streams: number
  readonly seq: number
  readonly lastSeenAgeMs: number
}

/** Native backend facts in `/status`. */
export interface NativeStatus {
  readonly backend: 'win32-toast' | 'linux-dbus' | 'none'
  readonly available: boolean
  /** Whether the native click path is registered; display does not depend on it. */
  readonly click: 'ready' | 'pending' | 'failed' | 'unsupported'
  /** Fixed reason the last availability probe failed, or `null`. */
  readonly reason: string | null
  /** Display identity, when a Windows backend resolved one. */
  readonly identity?: { readonly aumid: string | null; readonly source: string | null } | null
  /** The platform notification setting, when the backend read one. */
  readonly setting?: string | null
  /** Whether a toast click can reach the desktop app. */
  readonly launch?: 'available' | 'unavailable' | 'unknown'
  /** The last failed stage, when the backend recorded one. */
  readonly lastError?: {
    readonly stage: 'registration' | 'show' | 'history'
    readonly code: string
    readonly atMs: number
  } | null
}

/** Lifetime counters in `/status`. */
export interface CounterSnapshot {
  readonly deliveries: number
  readonly browser: number
  readonly native: number
  readonly clicks: number
  readonly dropped: number
}

/** One startup self-check row. */
export interface SelfCheckItem {
  readonly name: string
  readonly ok: boolean
  readonly detail?: string
}

/** Startup self-check result in `/status`. */
export interface SelfCheckSnapshot {
  readonly ok: boolean
  readonly checks: readonly SelfCheckItem[]
}

/** One settled click in `/status`. */
export interface RecentClick {
  readonly clickId: string
  readonly entry: ClickEntry
  readonly result: AckResult
  readonly targetKind: TargetKind
  readonly pageId: string | null
  readonly atMs: number
}

/** Payload of `GET /dnotify/status`; never contains a token, cookie, or full URL. */
export interface StatusSnapshot {
  readonly version: string
  readonly dsh: string
  readonly runtime: Runtime
  readonly startedAtMs: number
  readonly pages: readonly PageStatus[]
  readonly native: NativeStatus
  readonly counters: CounterSnapshot
  /** Frames the SSE hub refused because one page stopped reading. */
  readonly sseDropped: number
  readonly selfCheck: SelfCheckSnapshot
  readonly entryUrl: boolean
  readonly recentClicks: readonly RecentClick[]
}

/** Failure codes with their fixed HTTP status and title. */
export const PROBLEM_CODES = {
  'token-invalid': { status: 403, title: 'Notification token invalid' },
  'token-expired': { status: 410, title: 'Notification token expired' },
  'token-reused': { status: 409, title: 'Notification token already used' },
  'token-store-unavailable': { status: 503, title: 'Notification token store unavailable' },
  'origin-mismatch': { status: 403, title: 'Cross-origin request rejected' },
  'client-header-required': { status: 403, title: 'Client header required' },
  'body-invalid': { status: 400, title: 'Request body invalid' },
  'body-too-large': { status: 413, title: 'Request body too large' },
  'rate-limited': { status: 429, title: 'Too many requests' },
  'target-invalid': { status: 403, title: 'Notification target invalid' },
  'desktop-unsupported': { status: 410, title: 'Desktop runtime cannot use this entrance' },
  forbidden: { status: 403, title: 'Forbidden' },
  'server-busy': { status: 503, title: 'Notification service busy' },
  internal: { status: 500, title: 'Internal error' },
} as const

/** One failure code. */
export type ProblemCode = keyof typeof PROBLEM_CODES

/** Base URL used by RFC 9457 `type` values. */
export const PROBLEM_BASE = 'https://github.com/YunAxis/dsh-desktop-notify/problems/'

/** RFC 9457 problem body. */
export interface Problem {
  readonly type: string
  readonly title: string
  readonly status: number
  readonly detail: string
  readonly instance: string
}

/** Fixed page-id shape; the client generates it, the host enforces its bounds. */
export const PAGE_ID_PATTERN = /^p_[0-9a-f]{16}$/

/** Fixed delivery-id shape. */
export const DELIVERY_ID_PATTERN = /^d_[0-9a-f]{16}$/

/** Fixed click-id shape. */
export const CLICK_ID_PATTERN = /^c_[0-9a-f]{16}$/

/**
 * Hard limits. Every collection the host keeps is bounded by one of these,
 * and every external text is measured in Unicode code points, not bytes.
 */
export const LIMITS = {
  requestBodyBytes: 4 * 1024,
  titleCodePoints: 200,
  bodyCodePoints: 500,
  tokenBytes: 2 * 1024,
  pagesMax: 64,
  pageIdleMs: 10 * 60 * 1000,
  pageFreshMs: 2 * 60 * 1000,
  presenceBeatMs: 60 * 1000,
  ssePingMs: 25 * 1000,
  sseQueueDepth: 16,
} as const

/** Header the browser half sends on every data route. */
export const CLIENT_HEADER = 'x-ddn-client'

/** Value of {@link CLIENT_HEADER}. */
export const CLIENT_HEADER_VALUE = '1'

/** Session and page context a notification is about. */
export interface NotificationContext {
  readonly sessionId: string | null
  readonly sessionTitle: string | null
  readonly pageId: string | null
}

/** Actions the plugin page may ask the host to perform on the Firefox profile. */
export type FirefoxPrefAction = 'status' | 'set' | 'revert'

/** Why the host cannot manage the Firefox preference for this request. */
export type FirefoxPrefReason =
  | 'not-windows'
  | 'remote'
  | 'no-profile'
  | 'user-js-unreadable'
  | 'user-js-symlink'

/** One Firefox profile's notification-backend preference state. */
export interface FirefoxPrefSnapshot {
  readonly available: boolean
  /** True only when the host can read and replace `user.js` for this request. */
  readonly writable: boolean
  /** True when the browser and the DSH host are on the same machine. */
  readonly local: boolean
  readonly profile: string | null
  readonly configured: boolean
  readonly managed: boolean
  readonly value: boolean | null
  /** Why the preference cannot be managed; null when `writable` is true. */
  readonly reason: FirefoxPrefReason | null
  /** Present only when the request asked the host to restart Firefox. */
  readonly restart?: 'ok' | 'failed' | 'unsupported' | 'no-profile'
}

/** One target a notification can open. */
export interface NotificationTarget {
  readonly target: ClickTarget
}
