// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { LoggerLike } from '../../src/host/dsh.ts'
import type { Notifier } from '../../src/host/notifier.ts'
import type { SessionSource } from '../../src/host/sessions.ts'
import { intentFromSessionEvent, startSessions } from '../../src/host/sessions.ts'

const session = { id: 'session-1' }

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function event(type: string, data: Record<string, unknown> = {}) {
  return { type, data }
}

describe('intentFromSessionEvent', () => {
  it('maps the notifying session events', () => {
    expect(intentFromSessionEvent(session, event('turn/end', { reason: 'completed' }))).toEqual({
      kind: 'turn-end',
      sessionId: 'session-1',
      sessionTitle: null,
      detail: 'completed',
    })
    expect(intentFromSessionEvent(session, event('approval/asked'))).toMatchObject({
      kind: 'approval-asked',
      sessionId: 'session-1',
    })
    expect(intentFromSessionEvent(session, event('job/settled'))).toMatchObject({
      kind: 'job-settled',
    })
    expect(intentFromSessionEvent(session, event('team/task'))).toMatchObject({
      kind: 'team-task',
    })
    expect(intentFromSessionEvent(session, event('compaction/end'))).toMatchObject({
      kind: 'compaction-end',
    })
  })

  it('notifies only scheduled user messages', () => {
    expect(
      intentFromSessionEvent(session, event('user/message', { source: { kind: 'schedule' } })),
    ).toMatchObject({ kind: 'schedule' })
    expect(
      intentFromSessionEvent(session, event('user/message', { source: { kind: 'user' } })),
    ).toBeNull()
    expect(intentFromSessionEvent(session, event('user/message'))).toBeNull()
  })

  it('ignores unknown events and sessions without an id', () => {
    expect(intentFromSessionEvent(session, event('step/end'))).toBeNull()
    expect(intentFromSessionEvent({}, event('turn/end'))).toBeNull()
    expect(intentFromSessionEvent(session, { type: 42 })).toBeNull()
    expect(intentFromSessionEvent(session, null)).toBeNull()
  })

  it('accepts a session with its id under the header', () => {
    expect(
      intentFromSessionEvent({ header: { id: 'session-2' } }, event('turn/end')),
    ).toMatchObject({
      sessionId: 'session-2',
    })
  })
})

describe('startSessions', () => {
  it('subscribes once and forwards notifying events to the notifier', async () => {
    const listeners: ((session: unknown, event: unknown) => void)[] = []
    const disposers: (() => void)[] = []
    const ctx: SessionSource = {
      on: (_event, listener) => {
        listeners.push(listener)
        return () => undefined
      },
      effect: (execute) => {
        const dispose = execute()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => undefined
      },
    }
    const notify = vi.fn(async () => ({
      lane: 'silent' as const,
      delivered: false,
    }))
    startSessions(ctx, { notify } as unknown as Notifier, logger)
    expect(listeners).toHaveLength(1)

    listeners[0]?.(session, event('turn/end', { reason: 'completed' }))
    listeners[0]?.(session, event('step/end'))
    await vi.waitFor(() => {
      expect(notify).toHaveBeenCalledTimes(1)
    })
    expect(disposers).toHaveLength(1)
  })
})
