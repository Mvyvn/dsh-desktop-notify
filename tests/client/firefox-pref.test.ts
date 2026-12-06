// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  changeFirefoxPref,
  isFirefox,
  isFirefoxOnWindows,
  readFirefoxPref,
} from '../../src/client/firefox-pref.ts'
import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from '../../src/shared/contract.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Firefox preference client', () => {
  it('recognizes Firefox and not Chrome', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
    })
    expect(isFirefox()).toBe(true)
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36',
    })
    expect(isFirefox()).toBe(false)
  })

  it('limits the compatibility preference to Firefox on Windows', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
    })
    expect(isFirefoxOnWindows()).toBe(true)
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
    })
    expect(isFirefoxOnWindows()).toBe(false)
    vi.stubGlobal('navigator', {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:140.0) Gecko/20100101 Firefox/140.0',
    })
    expect(isFirefoxOnWindows()).toBe(false)
  })

  it('reads and writes through the host route', async () => {
    const snapshot = {
      available: true,
      writable: true,
      local: true,
      profile: 'default',
      configured: true,
      managed: false,
      value: false,
      reason: null,
    }
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => snapshot,
    }))
    vi.stubGlobal('fetch', fetchMock)

    expect(await readFirefoxPref()).toEqual(snapshot)
    expect(await changeFirefoxPref('set')).toEqual(snapshot)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/dnotify/firefox-pref',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
        }),
        body: JSON.stringify({ action: 'status', restart: false }),
      }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/dnotify/firefox-pref',
      expect.objectContaining({ body: JSON.stringify({ action: 'set', restart: true }) }),
    )
  })

  it('accepts a readable snapshot from a symlinked user.js', async () => {
    const snapshot = {
      available: true,
      writable: false,
      local: true,
      profile: 'default',
      configured: true,
      managed: false,
      value: false,
      reason: 'user-js-symlink',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => snapshot })),
    )
    expect(await readFirefoxPref()).toEqual(snapshot)
  })

  it('returns null on a failed route instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    )
    expect(await readFirefoxPref()).toBeNull()
  })
})
