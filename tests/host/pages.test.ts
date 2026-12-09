// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { PageRegistry, parsePageId } from '../../src/host/page-registry.ts'
import { makePageId, type PageId } from '../../src/shared/ids.ts'

const BASE = 1_767_225_600_000

function clock(start = BASE) {
  let value = start
  return {
    now: () => value,
    advance(ms: number) {
      value += ms
    },
  }
}

function id(n: number): PageId {
  return makePageId(() => n / 256)
}

const pageA = id(1)
const pageB = id(2)
const pageC = id(3)

function report(seq: number, overrides: Partial<Parameters<PageRegistry['report']>[1]> = {}) {
  return {
    seq,
    focused: false,
    visibility: 'hidden' as const,
    sessionId: null,
    path: '/',
    runtime: 'web' as const,
    ...overrides,
  }
}

describe('PageRegistry', () => {
  it('accepts a first report and rejects a non-increasing sequence', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    expect(registry.report(pageA, report(1))).toEqual({ accepted: true, inconsistent: false })
    expect(registry.report(pageA, report(1))).toEqual({ accepted: false, reason: 'stale' })
    expect(registry.report(pageA, report(0))).toEqual({ accepted: false, reason: 'stale' })
    expect(registry.report(pageA, report(2))).toEqual({ accepted: true, inconsistent: false })
    expect(registry.get(pageA)?.seq).toBe(2)
  })

  it('normalizes contradictory focus and records the inconsistency', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    expect(registry.report(pageA, report(1, { focused: true, visibility: 'hidden' }))).toEqual({
      accepted: true,
      inconsistent: true,
    })
    expect(registry.get(pageA)?.focused).toBe(false)
  })

  it('tracks streams per page and keeps zero as the floor', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    expect(registry.attach(pageA)).toBe(true)
    expect(registry.attach(pageA)).toBe(true)
    expect(registry.get(pageA)?.streams).toBe(2)
    registry.detach(pageA)
    registry.detach(pageA)
    registry.detach(pageA)
    expect(registry.get(pageA)?.streams).toBe(0)
  })

  it('evicts the least recent unattached page when full', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now, maxPages: 2 })
    registry.report(pageA, report(1))
    times.advance(1)
    registry.report(pageB, report(1))
    times.advance(1)
    expect(registry.report(pageC, report(1))).toEqual({ accepted: true, inconsistent: false })
    expect(registry.get(pageA)).toBeUndefined()
    expect(registry.get(pageB)).toBeDefined()
    expect(registry.get(pageC)).toBeDefined()
  })

  it('never evicts a live page and refuses the new one when all are live', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now, maxPages: 2 })
    registry.attach(pageA)
    registry.attach(pageB)
    expect(registry.attach(pageC)).toBe(false)
    expect(registry.report(pageC, report(1))).toEqual({ accepted: false, reason: 'capacity' })
    expect(registry.get(pageA)?.streams).toBe(1)
    expect(registry.get(pageB)?.streams).toBe(1)
  })

  it('prunes only disconnected pages past the idle window', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.attach(pageA)
    registry.report(pageB, report(1))
    times.advance(11 * 60 * 1000)
    expect(registry.prune()).toBe(1)
    expect(registry.get(pageA)).toBeDefined()
    expect(registry.get(pageB)).toBeUndefined()
  })

  it('accepts a report that follows the SSE placeholder', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.attach(pageA)
    expect(registry.report(pageA, report(1, { runtime: 'desktop' }))).toEqual({
      accepted: true,
      inconsistent: false,
    })
    expect(registry.get(pageA)?.runtime).toBe('desktop')
    expect(registry.get(pageA)?.streams).toBe(1)
  })

  it('exposes a focused-first delivery snapshot', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.attach(pageA)
    registry.attach(pageB)
    registry.report(pageA, report(1, { focused: true, visibility: 'visible', sessionId: 's-a' }))
    registry.report(pageB, report(1, { focused: false, visibility: 'visible' }))
    expect(registry.bestPage()?.pageId).toBe(pageA)
    expect(registry.snapshot().map((page) => page.pageId)).toEqual([pageA, pageB])
  })

  it('refreshes presence on a beat without claiming attention', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.attach(pageA)
    registry.report(pageA, report(1))
    times.advance(5 * 60 * 1000)
    registry.report(pageA, report(2, { beat: true }))
    // Presence moved, attention did not: the page is alive but unattended.
    expect(registry.get(pageA)?.lastSeenMs).toBe(times.now())
    expect(registry.get(pageA)?.attentionMs).toBe(BASE)
    expect(registry.deliveryPages()[0]?.attentionMs).toBe(BASE)
  })

  it('keeps a first-report beat out of attention', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.report(pageA, report(1, { beat: true }))
    expect(registry.get(pageA)?.lastSeenMs).toBe(BASE)
    expect(registry.get(pageA)?.attentionMs).toBeNull()
    // Only a real report opens the silence window.
    times.advance(1_000)
    registry.report(pageA, report(2))
    expect(registry.get(pageA)?.attentionMs).toBe(times.now())
  })

  it('does not grant attention when the stream arrives before the report', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.attach(pageA)
    expect(registry.get(pageA)?.attentionMs).toBeNull()
    times.advance(1_000)
    registry.report(pageA, report(1))
    expect(registry.get(pageA)?.attentionMs).toBe(times.now())
  })

  it('remembers whether a page ever held a stream', () => {
    const times = clock()
    const registry = new PageRegistry({ now: times.now })
    registry.report(pageA, report(1))
    expect(registry.get(pageA)?.hasStreamed).toBe(false)
    registry.attach(pageA)
    expect(registry.get(pageA)?.hasStreamed).toBe(true)
    registry.detach(pageA)
    // Losing the stream does not erase the fact that it once existed.
    expect(registry.get(pageA)?.hasStreamed).toBe(true)
    expect(registry.get(pageA)?.streams).toBe(0)
  })

  it('parses only ids in the fixed shape', () => {
    expect(parsePageId(pageA)).toBe(pageA)
    expect(parsePageId('p_short')).toBeNull()
    expect(parsePageId('d_0123456789abcdef')).toBeNull()
  })
})
