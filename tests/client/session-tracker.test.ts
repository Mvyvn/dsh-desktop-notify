// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { SessionListStateLike } from '../../src/client/dsh-ctx.ts'
import { createSessionTracker } from '../../src/client/session-tracker.ts'

function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: (): T => value,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next: T): void {
      value = next
      for (const listener of [...listeners]) listener()
    },
    listeners: (): number => listeners.size,
  }
}

const row = (mainView: number) => ({ retainedBy: { mainView } })

describe('createSessionTracker', () => {
  it('reads mainView from the list row without a per-session source', () => {
    const list = store<SessionListStateLike>({
      ids: ['a', 'b'],
      byId: { a: row(0), b: row(1) },
    })
    const retainInfo = vi.fn()
    const tracker = createSessionTracker({
      sessions: { list, retainInfo },
      onChange: () => undefined,
    })
    expect(tracker.current()).toBe('b')
    expect(retainInfo).not.toHaveBeenCalled()
    tracker.dispose()
  })

  it('follows the list snapshot when the main view moves', () => {
    const list = store<SessionListStateLike>({
      ids: ['a', 'b'],
      byId: { a: row(0), b: row(1) },
    })
    const changes: (string | null)[] = []
    const tracker = createSessionTracker({
      sessions: { list, retainInfo: vi.fn() },
      onChange: (id) => changes.push(id),
    })
    list.set({ ids: ['a', 'b'], byId: { a: row(1), b: row(0) } })
    expect(tracker.current()).toBe('a')
    expect(changes).toEqual(['b', 'a'])
    list.set({ ids: ['a', 'b'], byId: { a: row(0), b: row(0) } })
    expect(tracker.current()).toBeNull()
    expect(changes).toEqual(['b', 'a', null])
    tracker.dispose()
  })

  it('falls back to retainInfo when the list rows carry no byId', () => {
    const retained = store<{ retainedBy?: Readonly<Record<string, number>> }>(row(1))
    const list = store<SessionListStateLike>({ ids: ['old'] })
    const retainInfo = vi.fn(() => retained)
    const changes: (string | null)[] = []
    const tracker = createSessionTracker({
      sessions: { list, retainInfo },
      onChange: (id) => changes.push(id),
    })
    expect(retainInfo).toHaveBeenCalledWith('old')
    expect(tracker.current()).toBe('old')
    retained.set({ retainedBy: {} })
    expect(tracker.current()).toBeNull()
    expect(changes).toEqual(['old', null])
    tracker.dispose()
  })

  it('removes every subscription it added', () => {
    const retained = store<{ retainedBy?: Readonly<Record<string, number>> }>(row(1))
    const list = store<SessionListStateLike>({ ids: ['old'] })
    const tracker = createSessionTracker({
      sessions: { list, retainInfo: () => retained },
      onChange: () => undefined,
    })
    expect(list.listeners()).toBe(1)
    expect(retained.listeners()).toBe(1)
    tracker.dispose()
    expect(list.listeners()).toBe(0)
    expect(retained.listeners()).toBe(0)
  })
})
