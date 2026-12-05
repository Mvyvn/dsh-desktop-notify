// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Executing a click target inside the page.
 *
 * The page is the only place a session can be selected, so the worker hands
 * the target here after focusing a window. Failures are values: the caller
 * turns them into a `POST /dnotify/ack` result, never an exception.
 */

import type { BuiltinPage, ClickTarget } from '../shared/target.ts'
import { encodeTarget } from '../shared/target.ts'
import { DEEP_LINK_KEY } from './deeplink.ts'
import { type ClientContext, serviceOf, type UiWorkspaceLike } from './dsh-ctx.ts'

/** `ctx.pluginNavigation` face of DSH 0.2.2's plugin manager. */
export interface PluginNavigationLike {
  openList(): void
}

/** Why a target could not be executed. */
export type NavigateFailure =
  /** The workspace service is not mounted yet (page still booting). */
  | 'not-ready'
  /** `openSession` threw: the session is unknown or archived on this client. */
  | 'session-failed'
  /** DSH exposes no public client API for this page. */
  | 'no-page-api'
  /** The page service exists but refused the navigation. */
  | 'page-failed'
  /** There is no browser window to open an external URL in. */
  | 'no-window'

/** Whether the target was handed to the UI. */
export type NavigateOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: NavigateFailure }

const WORKSPACE_SERVICE = 'uiWorkspace'
const PLUGIN_NAVIGATION_SERVICE = 'pluginNavigation'

/**
 * Build the hash form of a target.
 *
 * The wire form is percent-encoded once more than the fragment itself so the
 * page's `URLSearchParams` decode yields the exact wire string
 * `shared/target.ts` understands. The host builds the same link when it signs
 * a delivery; this is the page-side copy for links the browser must own.
 */
export function deepLinkFor(origin: string, target: ClickTarget): string {
  return `${origin.replace(/\/+$/, '')}/#${DEEP_LINK_KEY}=${encodeURIComponent(encodeTarget(target))}`
}

/** Execute one target; `none` is a no-op success. */
export function openTarget(ctx: ClientContext, target: ClickTarget): NavigateOutcome {
  switch (target.kind) {
    case 'none':
      return { ok: true }
    case 'session':
      return openSession(ctx, target.sessionId)
    case 'page':
      return openPage(ctx, target.page)
    case 'url':
      return openExternal(target.url)
  }
}

function openSession(ctx: ClientContext, sessionId: string): NavigateOutcome {
  const workspace = serviceOf<UiWorkspaceLike>(ctx, WORKSPACE_SERVICE)
  if (workspace === undefined) return { ok: false, reason: 'not-ready' }
  try {
    // DSH's `openSession` is synchronous `void`; not throwing is the strongest
    // success signal the client API offers, so no retry or reload follows.
    workspace.openSession(sessionId)
    return { ok: true }
  } catch {
    return { ok: false, reason: 'session-failed' }
  }
}

/**
 * Open one built-in page.
 *
 * DSH 0.2.2 exposes `ctx.pluginNavigation.openList()` for the Plugins panel.
 * It exposes no way to open the Settings dialog on a section: the dialog's
 * open state and active section live in ui-settings-general's private shell
 * store, the only entry is the `settings.open` keyboard command, and
 * `ctx.shortcuts` has no run-by-id. There is no `ctx.uiSettings` service, so
 * `settings-plugins` reports `no-page-api` rather than guessing at DOM.
 */
function openPage(ctx: ClientContext, page: BuiltinPage): NavigateOutcome {
  if (page === 'settings-plugins') return { ok: false, reason: 'no-page-api' }
  const navigation = serviceOf<PluginNavigationLike>(ctx, PLUGIN_NAVIGATION_SERVICE)
  if (navigation === undefined) return { ok: false, reason: 'no-page-api' }
  try {
    navigation.openList()
    return { ok: true }
  } catch {
    return { ok: false, reason: 'page-failed' }
  }
}

function openExternal(url: string): NavigateOutcome {
  if (typeof window === 'undefined') return { ok: false, reason: 'no-window' }
  // `noopener` keeps the authenticated loopback page out of the opened site's
  // reach through `window.opener`. It also makes `window.open` return null
  // even on success, so a browser-blocked popup cannot be observed here; the
  // ack reports the attempt.
  window.open(url, '_blank', 'noopener')
  return { ok: true }
}
