// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { planActivation } from '../../src/domain/activation.ts'
import { type DeliveryPage, pickDeliveryPage } from '../../src/domain/page-selection.ts'

const NOW = 1_767_225_600_000

function page(overrides: Partial<DeliveryPage> & { pageId: string }): DeliveryPage {
  return { focused: false, sessionId: null, lastSeenMs: NOW, streams: 1, ...overrides }
}

describe('planActivation', () => {
  const attached = [page({ pageId: 'p_0000000000000001' })]

  it('ignores an empty target instead of opening a window', () => {
    expect(planActivation({ kind: 'none' }, attached, NOW)).toEqual({ kind: 'ignore' })
  })

  it('delivers a session target to the attached page', () => {
    expect(planActivation({ kind: 'session', sessionId: 's-1' }, attached, NOW)).toEqual({
      kind: 'deliver',
      pageId: 'p_0000000000000001',
    })
  })

  it('opens a deep link when no page is attached', () => {
    expect(planActivation({ kind: 'session', sessionId: 's-1' }, [], NOW)).toEqual({
      kind: 'open-deep-link',
    })
  })

  it('ignores attached pages for a url target and always opens it externally', () => {
    expect(planActivation({ kind: 'url', url: 'https://example.com/' }, attached, NOW)).toEqual({
      kind: 'open-url',
      url: 'https://example.com/',
    })
  })

  it('opens the built-in page deep link when no page is attached', () => {
    expect(planActivation({ kind: 'page', page: 'plugins' }, [], NOW)).toEqual({
      kind: 'open-deep-link',
    })
  })

  it('never plans an open action while a deliverable page exists', () => {
    const targets = [
      { kind: 'session', sessionId: 's-1' },
      { kind: 'page', page: 'plugins' },
    ] as const
    for (const target of targets) {
      expect(planActivation(target, attached, NOW).kind).toBe('deliver')
    }
  })
})

describe('pickDeliveryPage', () => {
  it('prefers the focused page over a more recent unfocused one', () => {
    const focused = page({ pageId: 'p_0000000000000002', focused: true, lastSeenMs: NOW - 5_000 })
    const recent = page({ pageId: 'p_0000000000000003', lastSeenMs: NOW })
    expect(pickDeliveryPage([recent, focused], NOW)?.pageId).toBe('p_0000000000000002')
  })

  it('picks the most recent page when none is focused', () => {
    const older = page({ pageId: 'p_0000000000000004', lastSeenMs: NOW - 5_000 })
    const newer = page({ pageId: 'p_0000000000000005', lastSeenMs: NOW })
    expect(pickDeliveryPage([older, newer], NOW)?.pageId).toBe('p_0000000000000005')
  })

  it('breaks ties by page id so the choice is deterministic', () => {
    const a = page({ pageId: 'p_0000000000000006' })
    const b = page({ pageId: 'p_0000000000000007' })
    expect(pickDeliveryPage([b, a], NOW)?.pageId).toBe('p_0000000000000006')
  })

  it('returns undefined when no page is deliverable', () => {
    const detached = page({ pageId: 'p_0000000000000008', streams: 0 })
    const stale = page({ pageId: 'p_0000000000000009', lastSeenMs: NOW - 10 * 60 * 1000 - 1 })
    expect(pickDeliveryPage([detached, stale], NOW)).toBeUndefined()
  })

  it('clamps a future timestamp instead of rejecting the page', () => {
    const skewed = page({ pageId: 'p_000000000000000a', lastSeenMs: NOW + 60_000 })
    expect(pickDeliveryPage([skewed], NOW)?.pageId).toBe('p_000000000000000a')
  })
})
