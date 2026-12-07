// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { readDeepLink, withoutDeepLink } from '../../src/client/deeplink.ts'
import type { SessionsLike, SnapshotStore } from '../../src/client/dsh-ctx.ts'
import { createPresence } from '../../src/client/presence.ts'
import { detectRuntime } from '../../src/client/runtime.ts'
import { createSessionTracker } from '../../src/client/session-tracker.ts'
import type { PageReport } from '../../src/shared/contract.ts'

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

  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0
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

function presenceFixture() {
  const document = new FakeDocument()
  const window = new FakeWindow()
  const sent: { report: PageReport; keepalive: boolean }[] = []
  const presence = createPresence({
    pageId: 'p_0123456789abcdef',
    runtime: 'web',
    document: document as unknown as Document,
    window: window as unknown as Window,
    location: { pathname: '/', search: '', hash: '' },
    getSessionId: () => 'session-a',
    getPermission: () => 'granted',
    getBrowserReady: () => true,
    send: (report, keepalive) => {
      sent.push({ report, keepalive })
    },
  })
  return { document, window, sent, presence }
}

describe('createPresence', () => {
  it('reports focus and blur with a monotonic sequence', () => {
    const { document, window, sent } = presenceFixture()
    window.emit('focus')
    document.focused = false
    window.emit('blur')
    expect(sent).toHaveLength(2)
    expect(sent[0]?.report).toMatchObject({
      pageId: 'p_0123456789abcdef',
      seq: 1,
      focused: true,
      visibility: 'visible',
      sessionId: 'session-a',
      runtime: 'web',
      permission: 'granted',
      browserReady: true,
    })
    expect(sent[1]?.report.seq).toBe(2)
    expect(sent[1]?.report.focused).toBe(false)
  })

  it('never reports focused while the page is hidden', () => {
    const { document, window, sent } = presenceFixture()
    document.visibilityState = 'hidden'
    document.focused = true
    window.emit('focus')
    expect(sent[0]?.report.visibility).toBe('hidden')
    expect(sent[0]?.report.focused).toBe(false)
  })

  it('sends pagehide with keepalive and a hidden state', () => {
    const { window, sent } = presenceFixture()
    window.emit('pagehide')
    expect(sent[0]?.keepalive).toBe(true)
    expect(sent[0]?.report.visibility).toBe('hidden')
    expect(sent[0]?.report.focused).toBe(false)
  })

  it('reports hash changes and clamps the path', () => {
    const document = new FakeDocument()
    const window = new FakeWindow()
    const sent: PageReport[] = []
    const presence = createPresence({
      pageId: 'p_0123456789abcdef',
      runtime: 'desktop',
      document: document as unknown as Document,
      window: window as unknown as Window,
      location: { pathname: `/${'a'.repeat(3_000)}`, search: '', hash: '' },
      getSessionId: () => null,
      send: (report) => {
        sent.push(report)
      },
    })
    window.emit('hashchange')
    expect(sent[0]?.path.length).toBe(2048)
    expect(sent[0]?.runtime).toBe('desktop')
    presence.dispose()
  })

  it('removes every listener on dispose', () => {
    const { document, window, sent, presence } = presenceFixture()
    presence.dispose()
    expect(window.count('focus')).toBe(0)
    expect(window.count('pagehide')).toBe(0)
    expect(document.count('visibilitychange')).toBe(0)
    window.emit('focus')
    expect(sent).toHaveLength(0)
  })
})

describe('createSessionTracker', () => {
  it('follows the main-view retention across sessions and list changes', () => {
    const list = new FakeStore<{ ids: readonly string[] }>({ ids: ['a', 'b'] })
    const infos = new Map<string, FakeStore<{ retainedBy?: Record<string, number> }>>([
      ['a', new FakeStore({ retainedBy: {} })],
      ['b', new FakeStore({ retainedBy: {} })],
    ])
    const sessions: SessionsLike = {
      list,
      retainInfo: (id) => infos.get(id) as SnapshotStore<{ retainedBy?: Record<string, number> }>,
    }
    const changes: (string | null)[] = []
    const tracker = createSessionTracker({ sessions, onChange: (id) => changes.push(id) })
    expect(tracker.current()).toBeNull()

    infos.get('a')?.set({ retainedBy: { mainView: 1 } })
    expect(tracker.current()).toBe('a')

    infos.get('a')?.set({ retainedBy: {} })
    infos.get('b')?.set({ retainedBy: { mainView: 1 } })
    expect(tracker.current()).toBe('b')

    infos.set('c', new FakeStore({ retainedBy: {} }))
    list.set({ ids: ['a', 'b', 'c'] })
    infos.get('b')?.set({ retainedBy: {} })
    infos.get('c')?.set({ retainedBy: { mainView: 1 } })
    expect(tracker.current()).toBe('c')

    tracker.dispose()
    infos.get('c')?.set({ retainedBy: {} })
    expect(changes.at(-1)).toBe('c')
  })

  it('degrades to null without a sessions service', () => {
    const tracker = createSessionTracker({ sessions: undefined, onChange: () => undefined })
    expect(tracker.current()).toBeNull()
    tracker.dispose()
  })
})

class FakeStore<T> {
  private value: T
  private readonly listeners = new Set<() => void>()

  constructor(initial: T) {
    this.value = initial
  }

  getSnapshot(): T {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  set(value: T): void {
    this.value = value
    for (const listener of this.listeners) listener()
  }
}

describe('runtime and deep links', () => {
  it('detects desktop only from the dsh-app scheme', () => {
    expect(detectRuntime({ protocol: 'dsh-app:' })).toBe('desktop')
    expect(detectRuntime({ protocol: 'http:' })).toBe('web')
    expect(detectRuntime({ protocol: 'https:' })).toBe('web')
  })

  it('decodes and clears only the plugin fragment key', () => {
    const hash = '#dsh-notify=session%3Asession-a&other=1'
    expect(readDeepLink(hash)).toEqual({ kind: 'session', sessionId: 'session-a' })
    expect(withoutDeepLink(hash)).toBe('#other=1')
    expect(withoutDeepLink('#other=1')).toBe('#other=1')
    expect(withoutDeepLink('#dsh-notify=none')).toBe('')
    expect(readDeepLink('')).toBeNull()
    expect(readDeepLink('#dsh-notify=page%3Aunknown')).toBeNull()
  })
})

describe('presence report shape', () => {
  it('includes the runtime and never a token', () => {
    const { window, sent } = presenceFixture()
    window.emit('focus')
    expect(Object.keys(sent[0]?.report ?? {}).sort()).toEqual([
      'browserReady',
      'focused',
      'pageId',
      'path',
      'permission',
      'runtime',
      'seq',
      'sessionId',
      'visibility',
    ])
  })
})

describe('input attention', () => {
  function beatFixture() {
    let nowMs = 1_000_000
    const document = new FakeDocument()
    const window = new FakeWindow()
    const sent: PageReport[] = []
    const presence = createPresence({
      pageId: 'p_0123456789abcdef',
      runtime: 'web',
      document: document as unknown as Document,
      window: window as unknown as Window,
      location: { pathname: '/', search: '', hash: '' },
      getSessionId: () => null,
      getPermission: () => 'granted',
      getBrowserReady: () => true,
      beatAfterMs: 60_000,
      now: () => nowMs,
      send: (report) => {
        sent.push(report)
      },
    })
    return {
      window,
      presence,
      sent,
      advance: (ms: number) => {
        nowMs += ms
      },
    }
  }

  it('turns the next keepalive into an event report after input', () => {
    const test = beatFixture()
    test.presence.reportNow()
    test.advance(60_000)
    test.presence.pulse()
    test.window.emit('keydown')
    test.advance(60_000)
    test.presence.pulse()
    expect(test.sent.map((report) => report.beat === true)).toEqual([false, true, false])
    test.presence.dispose()
  })

  it('listens to cheap input only and removes every listener on dispose', () => {
    const test = beatFixture()
    expect(test.window.count('keydown')).toBe(1)
    expect(test.window.count('pointerdown')).toBe(1)
    expect(test.window.count('wheel')).toBe(1)
    expect(test.window.count('scroll')).toBe(1)
    // Pointer movement is high-frequency and adds nothing to a minute window.
    expect(test.window.count('pointermove')).toBe(0)
    test.presence.dispose()
    expect(test.window.count('keydown')).toBe(0)
    expect(test.window.count('scroll')).toBe(0)
    test.window.emit('keydown')
    test.advance(60_000)
    test.presence.pulse()
    expect(test.sent).toHaveLength(0)
  })

  it('keeps reporting a beat without input', () => {
    const test = beatFixture()
    test.presence.reportNow()
    test.advance(60_000)
    test.presence.pulse()
    test.advance(60_000)
    test.presence.pulse()
    expect(test.sent.map((report) => report.beat === true)).toEqual([false, true, true])
    test.presence.dispose()
  })
})
