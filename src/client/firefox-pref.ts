// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** Browser-side calls for the managed Firefox notification preference. */

import {
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  type FirefoxPrefAction,
  type FirefoxPrefSnapshot,
} from '../shared/contract.ts'

const ENDPOINT = '/dnotify/firefox-pref'

/** Whether the current page is Firefox. */
export function isFirefox(): boolean {
  if (typeof navigator === 'undefined') return false
  return /\bFirefox\/\d+/.test(navigator.userAgent)
}

/** Whether the current page runs on Windows. */
export function isWindows(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Windows/i.test(navigator.userAgent)
}

/** The Firefox Notification Server preference only exists on Windows. */
export function isFirefoxOnWindows(): boolean {
  return isFirefox() && isWindows()
}

function snapshotOf(value: unknown): FirefoxPrefSnapshot | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.available !== 'boolean') return null
  if (typeof record.configured !== 'boolean' || typeof record.managed !== 'boolean') return null
  const profile = typeof record.profile === 'string' ? record.profile : null
  const rawValue = record.value
  const rawBool = typeof rawValue === 'boolean' ? rawValue : null
  const restart =
    record.restart === 'ok' || record.restart === 'failed' || record.restart === 'unsupported'
      ? record.restart
      : undefined
  return {
    available: record.available,
    profile,
    configured: record.configured,
    managed: record.managed,
    value: rawBool,
    ...(restart === undefined ? {} : { restart }),
  }
}

async function call(
  action: FirefoxPrefAction,
  restart: boolean,
  reopenUrl?: string,
): Promise<FirefoxPrefSnapshot | null> {
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ action, restart, ...(reopenUrl === undefined ? {} : { reopenUrl }) }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) return null
    return snapshotOf(await response.json())
  } catch {
    return null
  }
}

/** Read the host's view of the default Firefox profile preference. */
export function readFirefoxPref(): Promise<FirefoxPrefSnapshot | null> {
  return call('status', false)
}

/** Set the workaround (false) or revert it (true), optionally restarting Firefox. */
export function changeFirefoxPref(
  action: 'set' | 'revert',
  restart: boolean = true,
  reopenUrl?: string,
): Promise<FirefoxPrefSnapshot | null> {
  return call(action, restart, reopenUrl)
}
