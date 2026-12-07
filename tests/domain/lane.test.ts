// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { decideLane } from '../../src/domain/lane.ts'
import type { DeliveryPage } from '../../src/domain/page-selection.ts'
import { silenceReason } from '../../src/domain/silence.ts'

const NOW = 1_767_225_600_000

function page(overrides: Partial<DeliveryPage> & { pageId: string }): DeliveryPage {
  return {
    focused: false,
    sessionId: 'session-a',
    lastSeenMs: NOW - 1_000,
    streams: 1,
    ...overrides,
  }
}

const focused = page({ pageId: 'p_0000000000000001', focused: true })

describe('decideLane', () => {
  const base = {
    sessionId: 'session-target',
    mode: 'session' as const,
    browser: true,
    pages: [focused],
    now: NOW,
  }

  it('uses the browser lane when a web page is attached', () => {
    expect(decideLane({ ...base, runtime: 'web' })).toEqual({
      kind: 'browser',
      pageId: 'p_0000000000000001',
    })
  })

  it('uses the native lane when browser notifications are disabled', () => {
    expect(decideLane({ ...base, runtime: 'web', browser: false })).toEqual({
      kind: 'native',
      reason: 'browser-disabled',
    })
  })

  it('uses the native lane when no web page is attached', () => {
    expect(decideLane({ ...base, runtime: 'web', pages: [] })).toEqual({
      kind: 'native',
      reason: 'no-page',
    })
  })

  it('never sends a browser notification to a page without permission', () => {
    const blocked = page({
      pageId: 'p_0000000000000002',
      focused: true,
      permission: 'default',
    })
    expect(decideLane({ ...base, runtime: 'web', pages: [blocked] })).toEqual({
      kind: 'native',
      reason: 'permission',
    })
  })

  it('never sends a browser notification to a Firefox page needing compatibility setup', () => {
    const blocked = page({
      pageId: 'p_0000000000000003',
      focused: true,
      browserReady: false,
    })
    expect(decideLane({ ...base, runtime: 'web', pages: [blocked] })).toEqual({
      kind: 'native',
      reason: 'browser-ready',
    })
  })

  it('uses the browser lane on desktop while a page is attached', () => {
    expect(decideLane({ ...base, runtime: 'desktop' })).toEqual({
      kind: 'browser',
      pageId: 'p_0000000000000001',
    })
  })

  it('falls back on desktop when the attached page stopped reporting', () => {
    const stale = page({ pageId: 'p_0000000000000009', lastSeenMs: NOW - 11 * 60 * 1000 })
    expect(decideLane({ ...base, runtime: 'desktop', pages: [stale] })).toEqual({
      kind: 'native',
      reason: 'page-idle',
    })
  })

  it('uses the native lane on desktop with no attached page', () => {
    expect(decideLane({ ...base, runtime: 'desktop', pages: [] })).toEqual({
      kind: 'native',
      reason: 'desktop-no-page',
    })
  })

  it('silences the session the user is reading', () => {
    expect(decideLane({ ...base, runtime: 'web', sessionId: 'session-a' })).toEqual({
      kind: 'silent',
      reason: 'watching-session',
    })
  })

  it('does not silence another session in session mode', () => {
    expect(decideLane({ ...base, runtime: 'web', sessionId: 'session-b' })).toEqual({
      kind: 'browser',
      pageId: 'p_0000000000000001',
    })
  })

  it('silences every session in tab mode', () => {
    expect(decideLane({ ...base, runtime: 'web', mode: 'tab', sessionId: 'session-b' })).toEqual({
      kind: 'silent',
      reason: 'watching-tab',
    })
  })

  it('never silences in never mode', () => {
    expect(decideLane({ ...base, runtime: 'web', mode: 'never' })).toEqual({
      kind: 'browser',
      pageId: 'p_0000000000000001',
    })
  })

  it('refuses to deliver to a page without a stream or with a stale report', () => {
    const detached = page({ pageId: 'p_0000000000000002', streams: 0 })
    const stale = page({ pageId: 'p_0000000000000003', lastSeenMs: NOW - 11 * 60 * 1000 })
    expect(decideLane({ ...base, runtime: 'web', pages: [detached] })).toEqual({
      kind: 'native',
      reason: 'no-page',
    })
    expect(decideLane({ ...base, runtime: 'web', pages: [stale] })).toEqual({
      kind: 'native',
      reason: 'page-idle',
    })
  })

  it('keeps delivering to a beat-refreshed page that nobody touched', () => {
    const beatOnly = page({
      pageId: 'p_0000000000000007',
      lastSeenMs: NOW,
      attentionMs: NOW - 5 * 60 * 1000,
    })
    expect(
      decideLane({ ...base, runtime: 'web', sessionId: 'session-b', pages: [beatOnly] }),
    ).toEqual({ kind: 'browser', pageId: 'p_0000000000000007' })
  })

  it('produces exactly one lane kind for every input combination', () => {
    const runtimes = ['web', 'desktop'] as const
    const modes = ['session', 'tab', 'never'] as const
    const pages: readonly (readonly DeliveryPage[])[] = [
      [],
      [focused],
      [focused, page({ pageId: 'p_0000000000000004' })],
    ]
    for (const runtime of runtimes) {
      for (const mode of modes) {
        for (const snapshot of pages) {
          for (const sessionId of ['session-a', 'session-b', null]) {
            const lane = decideLane({ runtime, mode, pages: snapshot, sessionId, now: NOW })
            expect(['browser', 'native', 'silent']).toContain(lane.kind)
            if (lane.kind === 'browser') expect(lane.pageId).toMatch(/^p_/)
          }
        }
      }
    }
  })
})

describe('silenceReason', () => {
  it('does not silence a notification without a session in session mode', () => {
    expect(
      silenceReason({ mode: 'session', sessionId: null, pages: [focused], now: NOW }),
    ).toBeNull()
  })

  it('does not treat a stale focused report as attention', () => {
    const stale = page({
      pageId: 'p_0000000000000005',
      focused: true,
      lastSeenMs: NOW - 2 * 60 * 1000 - 1,
    })
    expect(silenceReason({ mode: 'tab', sessionId: null, pages: [stale], now: NOW })).toBeNull()
  })

  it('does not treat a liveness beat as attention', () => {
    const beatOnly = page({
      pageId: 'p_0000000000000008',
      focused: true,
      lastSeenMs: NOW,
      attentionMs: NOW - 2 * 60 * 1000 - 1,
    })
    expect(silenceReason({ mode: 'tab', sessionId: null, pages: [beatOnly], now: NOW })).toBeNull()
  })

  it('does not silence for an unfocused page', () => {
    const unfocused = page({ pageId: 'p_0000000000000006', focused: false })
    expect(silenceReason({ mode: 'tab', sessionId: null, pages: [unfocused], now: NOW })).toBeNull()
  })
})
