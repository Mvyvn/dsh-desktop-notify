// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * An idle page must keep the browser lane.
 *
 * The host only delivers to a page whose last report is inside the idle
 * window, and the page reports on DOM events alone. A tab nobody touches
 * therefore ages out and every notification quietly moves to the native
 * channel. The transport keepalive is the beat that prevents it, so this test
 * drives presence, the page registry, and the lane rule through one chain at
 * the cadence the host actually pings.
 */

import { describe, expect, it } from 'vitest'
import { createPresence } from '../../src/client/presence.ts'
import { decideLane } from '../../src/domain/lane.ts'
import { silenceReason } from '../../src/domain/silence.ts'
import { PageRegistry } from '../../src/host/page-registry.ts'
import { LIMITS } from '../../src/shared/contract.ts'
import { makePageId } from '../../src/shared/ids.ts'

const T0 = 1_767_225_600_000
const PING_MS = LIMITS.ssePingMs
const pageId = makePageId(() => 0xab / 256)

class FakeTarget {
  private readonly listeners = new Map<string, Set<() => void>>()

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

class FakeDocument extends FakeTarget {
  visibilityState: 'visible' | 'hidden' = 'visible'
  focused = true
  hasFocus(): boolean {
    return this.focused
  }
}

class FakeWindow extends FakeTarget {}

interface Chain {
  readonly registry: PageRegistry
  readonly presence: ReturnType<typeof createPresence>
  readonly document: FakeDocument
  readonly window: FakeWindow
  now(): number
  advance(ms: number): void
  sent(): number
}

function chain(beatAfterMs: number): Chain {
  let nowMs = T0
  let sent = 0
  const document = new FakeDocument()
  const window = new FakeWindow()
  const registry = new PageRegistry({ now: () => nowMs })
  const presence = createPresence({
    pageId,
    runtime: 'web',
    document: document as unknown as Document,
    window: window as unknown as Window,
    location: { pathname: '/', search: '', hash: '' },
    getSessionId: () => 'session-a',
    getPermission: () => 'granted',
    getBrowserReady: () => true,
    beatAfterMs,
    now: () => nowMs,
    send: (report) => {
      sent += 1
      const { pageId: _ignored, ...update } = report
      registry.report(pageId, update)
    },
  })
  registry.attach(pageId)
  return {
    registry,
    presence,
    document,
    window,
    now: () => nowMs,
    advance: (ms) => {
      nowMs += ms
    },
    sent: () => sent,
  }
}

/** Play the host keepalive for at least spanMs, in transport ticks. */
function keepAlive(test: Chain, spanMs: number): void {
  for (let elapsed = 0; elapsed < spanMs; elapsed += PING_MS) {
    test.advance(PING_MS)
    test.presence.pulse()
  }
}

function lane(registry: PageRegistry, now: number, sessionId = 'session-b') {
  return decideLane({
    runtime: 'web',
    sessionId,
    mode: 'session',
    browser: true,
    pages: registry.deliveryPages(),
    now,
  })
}

describe('idle page presence', () => {
  it('keeps the browser lane while nobody touches the page', () => {
    const test = chain(LIMITS.presenceBeatMs)
    test.presence.reportNow()
    keepAlive(test, LIMITS.pageIdleMs + 2 * PING_MS)
    expect(test.now()).toBeGreaterThan(T0 + LIMITS.pageIdleMs)
    expect(lane(test.registry, test.now())).toEqual({ kind: 'browser', pageId })
    test.presence.dispose()
  })

  it('falls back to native once the report window expires', () => {
    // The rollback case: without the beat nothing re-reports, the page ages
    // out, and the lane silently moves to the native channel.
    const test = chain(0)
    test.presence.reportNow()
    keepAlive(test, LIMITS.pageIdleMs + 2 * PING_MS)
    expect(lane(test.registry, test.now())).toEqual({ kind: 'native', reason: 'page-idle' })
    test.presence.dispose()
  })

  it('never turns a liveness beat into attention', () => {
    const test = chain(LIMITS.presenceBeatMs)
    test.document.focused = true
    test.presence.reportNow()
    keepAlive(test, LIMITS.pageFreshMs + PING_MS)
    const pages = test.registry.deliveryPages()
    // Still deliverable, but a beat is not evidence someone is watching.
    expect(lane(test.registry, test.now(), 'session-a')).toEqual({ kind: 'browser', pageId })
    expect(
      silenceReason({ mode: 'session', sessionId: 'session-a', pages, now: test.now() }),
    ).toBeNull()
    test.presence.dispose()
  })

  it('keeps silence on while the reader is active', () => {
    const test = chain(LIMITS.presenceBeatMs)
    test.document.focused = true
    test.presence.reportNow()
    for (let elapsed = 0; elapsed < 3 * 60 * 1000; elapsed += PING_MS) {
      test.advance(PING_MS)
      test.window.emit('scroll')
      test.presence.pulse()
    }
    const pages = test.registry.deliveryPages()
    // Input rides on the keepalive answer, so reading keeps the window open.
    expect(silenceReason({ mode: 'session', sessionId: 'session-a', pages, now: test.now() })).toBe(
      'watching-session',
    )
    test.presence.dispose()
  })

  it('stops beating on dispose', () => {
    const test = chain(LIMITS.presenceBeatMs)
    test.presence.reportNow()
    test.presence.dispose()
    const before = test.sent()
    keepAlive(test, 5 * 60 * 1000)
    expect(test.sent()).toBe(before)
  })

  it('keeps the beat well inside the delivery window', () => {
    expect(LIMITS.presenceBeatMs).toBeGreaterThan(0)
    expect(LIMITS.presenceBeatMs).toBeLessThanOrEqual(LIMITS.pageIdleMs / 4)
  })
})
