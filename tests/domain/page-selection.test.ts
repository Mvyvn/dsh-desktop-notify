// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { type DeliveryPage, isFresh } from '../../src/domain/page-selection.ts'

const NOW = 1_767_225_600_000

function page(overrides: Partial<DeliveryPage> = {}): DeliveryPage {
  return {
    pageId: 'p_0123456789abcdef',
    focused: true,
    sessionId: 's-1',
    lastSeenMs: NOW,
    streams: 1,
    ...overrides,
  }
}

describe('isFresh', () => {
  it('treats an explicit null attention as no silence window', () => {
    // The page is alive (and may even hold a stream), but no user-driven
    // report has arrived, so a beat must not suppress a notification.
    expect(isFresh(page({ attentionMs: null }), NOW)).toBe(false)
  })

  it('uses the last user-driven report when one exists', () => {
    expect(isFresh(page({ attentionMs: NOW - 1_000 }), NOW)).toBe(true)
    expect(isFresh(page({ attentionMs: NOW - 120_001 }), NOW)).toBe(false)
  })

  it('falls back to liveness for an older snapshot without the field', () => {
    expect(isFresh(page({ lastSeenMs: NOW - 1_000 }), NOW)).toBe(true)
    expect(isFresh(page({ lastSeenMs: NOW - 120_001 }), NOW)).toBe(false)
  })

  it('is never fresh without a stream', () => {
    expect(isFresh(page({ streams: 0, attentionMs: NOW }), NOW)).toBe(false)
  })
})
