// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The public `desktopNotify` contract for other DSH plugins.
 *
 * The service is a Cordis service (`ctx.get('desktopNotify')`), not an HTTP
 * endpoint: it runs inside the host process and therefore adds no network
 * surface. The shape follows v2's baseline so an existing caller can keep its
 * click objects and result handling, while `capabilities` lets it detect what
 * this version actually implements.
 */

/** Baseline protocol version this implementation reports. */
export const NOTIFY_API_VERSION = '1.2.0'

/**
 * Capabilities this version implements. The list only grows; callers probe it
 * instead of inferring behavior from the version string.
 */
export const NOTIFY_API_CAPABILITIES: readonly string[] = Object.freeze([
  'push',
  'pushAlways',
  'notify',
  'click.session',
  'click.page',
  'click.page.plugins',
  'click.url',
  'click.legacy-url',
  'web-notification',
  'native-notification',
])

/** Urgency accepted for v2 payload compatibility. */
export type NotifyUrgency = 'low' | 'normal' | 'critical'

/** One click target in the public vocabulary. */
export type NotifyClick =
  | { readonly type: 'none' }
  | { readonly type: 'session'; readonly sessionId: string }
  | { readonly type: 'page'; readonly page: 'plugins' }
  | { readonly type: 'url'; readonly url: string }

/**
 * Stable reason code for a notification that was not queued.
 *
 * Backend-specific failure text is deliberately not part of this contract:
 * the caller can branch on the code and read host logs for the concrete cause.
 */
export type NotifyApiReason =
  | ''
  | 'invalid-payload'
  | 'api-disabled'
  | 'duplicate'
  | 'silenced'
  | 'kind-disabled'
  | 'page-gone'
  | 'native-disabled'
  | 'backend-missing'
  | 'origin-unavailable'
  | 'internal'
  | 'unloaded'
  | 'dropped'

/** One external notification's session gate input. */
export type NotifySessionRef =
  | string
  | { readonly id: string }
  | readonly (string | { readonly id: string })[]

/** Payload accepted by `push`, `pushAlways`, and `notify`. */
export interface NotifyApiItem {
  readonly title: string
  readonly message?: string
  readonly urgency?: NotifyUrgency
  /**
   * Session(s) used only for the focused-session gate. Accepts a string, a
   * session-like object with `id`, or an array of either.
   */
  readonly sessionId?: NotifySessionRef
  /** What a click opens; omit or pass `null` for a non-clickable notification. */
  readonly click?: NotifyClick | null
  /** v2 compatibility: equivalent to `click: { type: 'url', url }`. */
  readonly url?: string
  /** Optional declared protocol version; `apiVersion` is accepted too. */
  readonly v?: string
  readonly apiVersion?: string
}

/** Structured result of one external notification. */
export interface NotifyApiOutcome {
  /** True when the payload was normalized and the API switch allowed a try. */
  readonly ok: boolean
  /**
   * True when the notification was accepted for delivery. For the native
   * channel this means the asynchronous display attempt was accepted; a later
   * backend failure is only logged and counted.
   */
  readonly queued: boolean
  /** True when the focused-session gate withheld the notification. */
  readonly silenced: boolean
  /**
   * Empty when queued; otherwise one of the stable codes in
   * {@link NotifyApiReason}. `ok: false` together with `internal` means the
   * adapter failed before a delivery attempt; `ok: false` with
   * `invalid-payload` means the payload was rejected.
   */
  readonly reason: NotifyApiReason
  /** The caller's declared version, or {@link NOTIFY_API_VERSION}. */
  readonly apiVersion: string
  /** True when the caller declared a higher major version this build does not know. */
  readonly unsupportedVersion: boolean
}

/** The Cordis service exposed under the name `desktopNotify`. */
export interface NotifyApi {
  /** Baseline protocol version implemented by this build. */
  readonly apiVersion: string
  /** Capabilities callers may probe. */
  readonly capabilities: readonly string[]
  /** Push through the focused-session gate; returns whether it was queued. */
  push(item: unknown): boolean
  /** Push regardless of the focused-session gate; still respects the API switch. */
  pushAlways(item: unknown): boolean
  /** Same path as `push`, with the reason for a dropped notification. */
  notify(item: unknown): NotifyApiOutcome
  /**
   * v2 exposed a serial LED control plane. This build has none; the property
   * stays for shape compatibility and is always `null`.
   */
  readonly led: null
}
