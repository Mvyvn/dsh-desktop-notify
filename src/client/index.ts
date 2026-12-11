// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The browser half of the plugin.
 *
 * One page load owns one page id, one presence reporter, and one delivery
 * stream. The page shows notifications through the service worker so a click
 * survives the page being closed; on desktop the host uses the native lane and
 * this half only reports presence and executes `navigate` commands.
 */

import {
  type AckReport,
  type AckResult,
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  type Delivery,
  type Runtime,
} from '../shared/contract.ts'
import { makePageId } from '../shared/ids.ts'
import { readDeepLink, withoutDeepLink } from './deeplink.ts'
import { asClientContext, type SessionsLike, serviceOf } from './dsh-ctx.ts'
import { createEventStream } from './event-stream.ts'
import { isFirefoxOnWindows, readFirefoxPref } from './firefox-pref.ts'
import type { NavigateOutcome } from './navigate.ts'
import { createNavigationQueue } from './navigation-queue.ts'
import { type NotificationRegistration, showDelivery } from './notify.ts'
import {
  createPageNotifier,
  type PageNotificationFailure,
  type PageNotifier,
  pageLaneUnavailable,
} from './page-notify.ts'
import { installPermissionPrompt, watchPermission } from './permission-prompt.ts'
import { createPresence, type Presence } from './presence.ts'
import { postPageReport } from './report.ts'
import { detectRuntime } from './runtime.ts'
import { createSessionTracker } from './session-tracker.ts'
import { type ReactLike, registerSettingsUi } from './settings-ui.ts'
import { reportStartup } from './startup.ts'
import { parseNavigateMessage } from './sw-message.ts'

const ACK_ENDPOINT = '/dnotify/ack'
const SW_URL = '/dnotify/sw.js'
/** How long the desktop page lane steps aside after a failed show. */
const PAGE_LANE_RETRY_MS = 60_000
const READY_TIMEOUT_MS = 3_000
const ACK_TIMEOUT_MS = 1_500

function postAck(report: AckReport): void {
  void fetch(ACK_ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
    },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(ACK_TIMEOUT_MS),
  }).catch(() => undefined)
}

function resultOf(outcome: NavigateOutcome): AckResult {
  if (outcome.ok) return 'navigated'
  return outcome.reason === 'not-ready' ? 'not-ready' : 'open-failed'
}

async function registrationWithin(ms: number): Promise<NotificationRegistration | null> {
  if (!('serviceWorker' in navigator)) return null
  try {
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), ms)
      }),
    ])
    return ready === null ? null : (ready as unknown as NotificationRegistration)
  } catch {
    return null
  }
}

/**
 * Load the browser half. Called by the shell's client module loader; the same
 * function is registered by `register.ts`. `ui.react` is the shell's React
 * module, passed only by the real loader so tests never need a renderer.
 */
export function apply(rawCtx: unknown, ui?: { readonly react: unknown }): void {
  const ctx = asClientContext(rawCtx)
  const runtime = detectRuntime(location)
  const pageId = makePageId()
  const sessions = serviceOf<SessionsLike>(ctx, 'sessions')
  const navigation = createNavigationQueue(ctx)

  let reportNow: () => void = () => undefined
  let browserReady = !isFirefoxOnWindows()
  let pageLaneTimer: ReturnType<typeof setTimeout> | null = null
  /** Connections this page has held; the first one is the load-time report. */
  let helloCount = 0
  const tracker = createSessionTracker({
    sessions,
    onChange: () => {
      reportNow()
    },
  })

  // Set once the stream exists: a report response can ask for a rebuild.
  let requestReconnect: () => void = () => undefined

  const presence: Presence = createPresence({
    pageId,
    runtime,
    document,
    window,
    location,
    getSessionId: () => tracker.current(),
    getBrowserReady: () => browserReady,
    // A page that already streamed is not a fresh visitor after a host
    // restart; the bit lets the report ask for a rebuild.
    getResume: () => helloCount > 0,
    // The beat keeps the delivery window open on the web host and carries
    // input for the silence decision in both runtimes.
    send: (report, keepalive) => {
      void postPageReport(report, { keepalive }).then((result) => {
        if (result.reconnect) requestReconnect()
      })
    },
  })
  reportNow = () => {
    presence.reportNow()
  }

  const retirePageLane = (reason: PageNotificationFailure): void => {
    // Desktop notifications prefer the page lane, so a surface that cannot
    // construct one would swallow every delivery without a trace. Step aside
    // for one retry window; the host falls back to the native backend while
    // this page reports itself unable to present.
    if (runtime !== 'desktop' || !pageLaneUnavailable(reason) || !browserReady) return
    browserReady = false
    reportNow()
    if (pageLaneTimer !== null) clearTimeout(pageLaneTimer)
    pageLaneTimer = setTimeout(() => {
      pageLaneTimer = null
      browserReady = true
      reportNow()
    }, PAGE_LANE_RETRY_MS)
  }

  if (
    runtime === 'desktop' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'default'
  ) {
    // Electron's permission handler grants non-media permissions, but the
    // renderer still starts at `default`. One request at load makes the
    // page-level notification lane usable without a polling loop.
    void Notification.requestPermission().then(() => {
      reportNow()
    })
  }

  if (runtime === 'web' && isFirefoxOnWindows()) {
    void readFirefoxPref().then((snapshot) => {
      // Only a same-machine profile that the host can actually manage may
      // gate the browser lane. A remote browser or an unreadable local
      // profile is a manual limitation, not a reason to disable notifications.
      browserReady = snapshot === null ? true : !(snapshot.writable && !snapshot.configured)
      reportNow()
    })
  }

  const pageNotifier: PageNotifier = createPageNotifier({
    focus: () => {
      // Firefox restores the window on the first call more reliably when the
      // notification surface is already closing; the second call asserts the
      // focus after that animation. Both are single-shot, not polling.
      window.focus()
      window.setTimeout(() => {
        window.focus()
      }, 120)
    },
    onActivate: (delivery, clickId) => {
      navigation.dispatch(delivery.target, (outcome) => {
        postAck({
          clickId,
          deliveryId: delivery.deliveryId,
          entry: 'browser-page',
          result: resultOf(outcome),
          detail: outcome.ok ? delivery.target.kind : outcome.reason,
        })
      })
    },
  })

  const closePageNotifications = (): void => {
    pageNotifier.closeAll()
  }
  window.addEventListener('pagehide', closePageNotifications)

  // The desktop shell renders the same plugin page, so the configuration form
  // and the startup report are not web-only. Only the browser permission
  // prompt is: Electron grants page notifications without asking the page.
  if (ui !== undefined) {
    registerSettingsUi(ctx, { react: ui.react as ReactLike })
  }
  void reportStartup()
  if (runtime === 'web') {
    installPermissionPrompt(ctx)
  }

  const stopPermissionReporting =
    runtime === 'web'
      ? watchPermission(() => {
          presence.reportNow()
        })
      : () => undefined

  const stream = createEventStream({
    pageId,
    document,
    window,
    onHello: () => {
      // Re-announce after a reconnect: a delivery decision must not depend on
      // a report that only happened before the connection dropped.
      presence.reportNow()
      // The first hello closes over the connection the load-time report
      // covers. A later one is a reconnect, which is how a host restart
      // reaches this page, and the new host's brief is still waiting for the
      // market count.
      helloCount += 1
      if (helloCount > 1) void reportStartup()
    },
    onPing: () => {
      // The host's keepalive is the only clock this page needs: it answers
      // with a presence beat at most once per interval while the stream is
      // readable, and a frozen page answers nothing at all.
      presence.pulse()
    },
    onBye: (reason) => {
      if (reason !== 'shutdown') return
      // The host is unloading the plugin: dismiss what this page still shows
      // and what the worker posted, so nothing stale survives the restart.
      pageNotifier.closeAll()
      void closeServiceWorkerNotifications()
    },
    onDelivery: (delivery: Delivery) => {
      void presentDelivery(runtime, delivery, pageNotifier, retirePageLane)
    },
    onNavigate: (command) => {
      navigation.dispatch(command.target)
    },
  })
  requestReconnect = () => {
    stream.reconnect()
  }

  const onWorkerMessage = (event: MessageEvent): void => {
    const parsed = parseNavigateMessage(event.data)
    if (parsed === null) return
    navigation.dispatch(parsed.target, (outcome) => {
      postAck({
        clickId: parsed.message.clickId,
        deliveryId: parsed.message.deliveryId,
        entry: 'browser-sw',
        result: resultOf(outcome),
        detail: outcome.ok ? parsed.target.kind : outcome.reason,
      })
    })
  }

  if (runtime === 'web' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register(SW_URL, { scope: '/' }).catch(() => undefined)
    navigator.serviceWorker.addEventListener('message', onWorkerMessage)
  }

  // A link opened by the OS carries its target in the fragment; consume it
  // once and remove only this plugin's key so a reload does not navigate again.
  const initialTarget = readDeepLink(location.hash)
  if (initialTarget !== null) {
    const nextHash = withoutDeepLink(location.hash)
    try {
      history.replaceState(null, '', `${location.pathname}${location.search}${nextHash}`)
    } catch {
      // A sandboxed page may refuse history writes; navigating still works.
    }
    navigation.dispatch(initialTarget)
  }

  stream.start()
  presence.reportNow()

  ctx.effect(
    () => () => {
      navigation.dispose()
      presence.dispose()
      stream.dispose()
      tracker.dispose()
      if (runtime === 'web' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onWorkerMessage)
      }
      window.removeEventListener('pagehide', closePageNotifications)
      stopPermissionReporting()
      if (pageLaneTimer !== null) clearTimeout(pageLaneTimer)
      pageNotifier.closeAll()
    },
    'dsh-desktop-notify: browser half',
  )
}

/** Close the worker's notifications; the browser owns what it keeps afterwards. */
async function closeServiceWorkerNotifications(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    const notifications = registration === undefined ? [] : await registration.getNotifications()
    for (const notification of notifications) notification.close()
  } catch {
    // A missing registration or permission only leaves the history as it was.
  }
}

async function presentDelivery(
  runtime: Runtime,
  delivery: Delivery,
  pageNotifier: PageNotifier,
  onUnavailable: (reason: PageNotificationFailure) => void,
): Promise<void> {
  // The page path keeps the click handler in the page. On desktop this is the
  // only path that can avoid opening a browser: Electron still shows the
  // Notification, but the click stays in the page and can switch the session.
  const pageResult = pageNotifier.show(delivery)
  if (!pageResult.shown) onUnavailable(pageResult.reason)
  if (pageResult.shown || pageResult.reason !== 'show-failed') return
  if (runtime !== 'web') return
  const registration = await registrationWithin(READY_TIMEOUT_MS)
  if (registration === null) return
  await showDelivery(registration, delivery)
}
