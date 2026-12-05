// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Structural types for the service-worker half.
 *
 * The client compiles against the DOM library, and the DOM library has no
 * `ServiceWorkerGlobalScope`. Adding `lib.webworker` would replace `self` and
 * the DOM globals the page half needs, so the worker declares only the members
 * it touches. `service-worker.ts` narrows `globalThis` through
 * `ServiceWorkerScope` exactly once.
 */

/** `data` this plugin stores on every notification it shows; untrusted in the worker. */
export interface NotificationClickData {
  readonly deliveryId: string
  readonly clickId: string
  /** Wire form from `shared/target.ts`; decoding is the worker's job. */
  readonly target: string
  readonly deepLink: string
}

/** Message the worker posts to the window it chose for the click. */
export interface NavigateMessage {
  readonly type: 'ddn:navigate'
  readonly clickId: string
  readonly deliveryId: string
  /** Wire form from `shared/target.ts`; the page decodes it again. */
  readonly target: string
}

/** A notification created by this origin's `showNotification`. */
export interface SwNotification {
  /** `ddn:<deliveryId>`; the worker ignores notifications carrying another tag. */
  readonly tag: string
  /** Untrusted: whatever the page stored when it showed the notification. */
  readonly data: unknown
  close(): void
}

/** Window client reachable from the worker; `WindowClient` satisfies this shape. */
export interface SwWindowClient {
  readonly url: string
  /** True for the tab the user is looking at; used to prefer an already active window. */
  readonly focused: boolean
  focus(): Promise<unknown>
  postMessage(message: unknown): void
}

/** The `clients` global surface the worker uses. */
export interface SwClients {
  matchAll(options: {
    readonly type: 'window'
    readonly includeUncontrolled: boolean
  }): Promise<readonly SwWindowClient[]>
  openWindow(url: string): Promise<unknown>
  claim(): Promise<void>
}

/** Extendable event surface shared by `install` and `activate`. */
export interface SwExtendableEvent {
  waitUntil(promise: Promise<unknown>): void
}

/** One notification click; only the fields this plugin reads. */
export interface SwNotificationClickEvent {
  readonly notification: SwNotification
  waitUntil(promise: Promise<unknown>): void
}

/**
 * The worker global scope, narrowed to what the plugin uses.
 *
 * Enumerating the event names here is also the guard that keeps a `fetch`
 * listener out of the service worker: there is no overload to register one.
 */
export interface ServiceWorkerScope {
  readonly clients: SwClients
  skipWaiting(): Promise<void>
  addEventListener(type: 'install', listener: (event: SwExtendableEvent) => void): void
  addEventListener(type: 'activate', listener: (event: SwExtendableEvent) => void): void
  addEventListener(
    type: 'notificationclick',
    listener: (event: SwNotificationClickEvent) => void,
  ): void
}
