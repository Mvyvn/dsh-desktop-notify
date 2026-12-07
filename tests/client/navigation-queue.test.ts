// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { ClientContext } from '../../src/client/dsh-ctx.ts'
import type { NavigateOutcome } from '../../src/client/navigate.ts'
import { createNavigationQueue } from '../../src/client/navigation-queue.ts'

interface Harness {
  readonly ctx: ClientContext
  readonly services: Map<string, unknown>
  readonly workspace: { openSession: ReturnType<typeof vi.fn> }
  emit(name: string): void
  listeners(): number
}

function harness(withWorkspace = false): Harness {
  const services = new Map<string, unknown>()
  const listeners = new Set<(name: string) => void>()
  const workspace = { openSession: vi.fn() }
  if (withWorkspace) services.set('uiWorkspace', workspace)
  const ctx: ClientContext = {
    effect: () => () => undefined,
    get: (name) => services.get(name),
    on: (_event, listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    ctx,
    services,
    workspace,
    emit: (name) => {
      for (const listener of [...listeners]) listener(name)
    },
    listeners: () => listeners.size,
  }
}

const target = { kind: 'session', sessionId: 'session-a' } as const

describe('createNavigationQueue', () => {
  it('executes immediately when the workspace service is available', () => {
    const test = harness(true)
    const outcomes: NavigateOutcome[] = []
    createNavigationQueue(test.ctx).dispatch(target, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual([{ ok: true }])
    expect(test.workspace.openSession).toHaveBeenCalledWith('session-a')
    expect(test.listeners()).toBe(0)
  })

  it('parks the target until the service registers, then removes the listener', () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    createNavigationQueue(test.ctx).dispatch(target, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual([])
    expect(test.listeners()).toBe(1)
    test.emit('someOtherService')
    expect(outcomes).toEqual([])
    test.services.set('uiWorkspace', test.workspace)
    test.emit('uiWorkspace')
    expect(outcomes).toEqual([{ ok: true }])
    expect(test.workspace.openSession).toHaveBeenCalledWith('session-a')
    expect(test.listeners()).toBe(0)
  })

  it('keeps at most one parked target: the newest replaces the older', () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    const queue = createNavigationQueue(test.ctx)
    queue.dispatch({ kind: 'session', sessionId: 'old' }, (outcome) => outcomes.push(outcome))
    queue.dispatch({ kind: 'session', sessionId: 'new' }, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual([{ ok: false, reason: 'not-ready' }])
    expect(test.listeners()).toBe(1)
    queue.dispose()
    expect(test.listeners()).toBe(0)
  })

  it('settles the parked target when a later click resolves immediately', () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    const queue = createNavigationQueue(test.ctx)
    queue.dispatch({ kind: 'session', sessionId: 'old' }, (outcome) => outcomes.push(outcome))
    queue.dispatch({ kind: 'none' }, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual([{ ok: false, reason: 'not-ready' }, { ok: true }])
    expect(test.listeners()).toBe(0)
    // The superseded target must not run when the service event arrives.
    test.emit('uiWorkspace')
    expect(test.workspace.openSession).not.toHaveBeenCalled()
  })

  it('refuses to park anything after dispose', () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    const queue = createNavigationQueue(test.ctx)
    queue.dispose()
    queue.dispatch(target, (outcome) => outcomes.push(outcome))
    expect(outcomes).toEqual([{ ok: false, reason: 'not-ready' }])
    expect(test.listeners()).toBe(0)
  })

  it('expires a wait that never sees the service', async () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    const queue = createNavigationQueue(test.ctx, 10)
    queue.dispatch(target, (outcome) => outcomes.push(outcome))
    await new Promise((resolve) => {
      setTimeout(resolve, 30)
    })
    expect(outcomes).toEqual([{ ok: false, reason: 'not-ready' }])
    expect(test.listeners()).toBe(0)
  })

  it('settles a parked target and detaches on dispose', () => {
    const test = harness(false)
    const outcomes: NavigateOutcome[] = []
    const queue = createNavigationQueue(test.ctx)
    queue.dispatch(target, (outcome) => outcomes.push(outcome))
    queue.dispose()
    expect(outcomes).toEqual([{ ok: false, reason: 'not-ready' }])
    expect(test.listeners()).toBe(0)
    // A second dispose is a no-op.
    queue.dispose()
    expect(outcomes).toHaveLength(1)
  })
})
