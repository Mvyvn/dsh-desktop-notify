// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import { buildNotification } from '../../src/domain/notification.ts'
import type { LoggerLike } from '../../src/host/dsh.ts'
import type { Notifier } from '../../src/host/notifier.ts'
import type { SessionFacts, SessionSource } from '../../src/host/sessions.ts'
import {
  intentFromSessionEvent,
  intentFromSubagentEnd,
  startSessions,
} from '../../src/host/sessions.ts'

const session = { id: 'session-1', header: { cwd: 'D:/Program/demo-project' } }

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function event(type: string, data: Record<string, unknown> = {}) {
  return { type, data }
}

const facts: SessionFacts = {
  get(name) {
    if (name === 'sessionTitle') {
      return {
        get: (target: unknown) =>
          target === session ? { title: '修复登录' } : { title: '调查日志' },
      }
    }
    if (name === 'sessions') {
      return {
        get: (id: string) => (id === 'session-1' ? session : { id, header: {} }),
      }
    }
    return undefined
  },
}

describe('intentFromSessionEvent', () => {
  it('maps the notifying session events', () => {
    expect(intentFromSessionEvent(session, event('turn/end'))).toEqual({
      kind: 'turn-end',
      sessionId: 'session-1',
      sessionTitle: null,
      workspace: 'demo-project',
      detail: '任务已完成',
      variant: 'success',
    })
    expect(intentFromSessionEvent(session, event('approval/asked'))).toMatchObject({
      kind: 'approval-asked',
      sessionId: 'session-1',
      detail: '[工具]（等待你的确认）',
    })
    expect(
      intentFromSessionEvent(
        session,
        event('job/settled', { label: 'npm test', status: 'failed', kind: 'job' }),
      ),
    ).toMatchObject({
      kind: 'job-settled',
      detail: 'npm test失败',
      variant: 'failure',
    })
    expect(intentFromSessionEvent(session, event('team/task'))).toMatchObject({
      kind: 'team-task',
      detail: '团队任务',
      variant: 'pending',
    })
    expect(intentFromSessionEvent(session, event('compaction/end'))).toMatchObject({
      kind: 'compaction-end',
      detail: '上下文已智能压缩',
      variant: 'success',
    })
  })

  it('uses the real session title and workspace from DSH', () => {
    const intent = intentFromSessionEvent(
      session,
      event('turn/end', { reason: { kind: 'completed' } }),
      facts,
    )
    expect(intent).toMatchObject({
      sessionTitle: '修复登录',
      workspace: 'demo-project',
      detail: '任务已完成',
      variant: 'success',
    })
    if (intent === null) throw new Error('expected a notification intent')
    const built = buildNotification(intent)
    expect(built.title).toBe('✅ DSH 任务完成')
    expect(built.body).toBe('demo-project/修复登录:任务已完成')
  })

  it('converts turn-end reasons instead of showing protocol values', () => {
    expect(
      intentFromSessionEvent(session, event('turn/end', { reason: { kind: 'aborted' } })),
    ).toMatchObject({ detail: '已中止' })
    expect(
      intentFromSessionEvent(
        session,
        event('turn/end', { reason: { kind: 'error', error: { message: 'boom' } } }),
      ),
    ).toMatchObject({ detail: '出错（boom）' })
  })

  it('uses the first paragraph of the ending output and the v2 reason wording', () => {
    const withOutput: SessionFacts = {
      ...facts,
      lastOutput: () => '第一段：构建通过\n\n第二段：部署完成',
    }
    expect(
      intentFromSessionEvent(
        session,
        event('turn/end', { reason: { kind: 'completed' } }),
        withOutput,
      ),
    ).toMatchObject({ detail: '第一段：构建通过' })
    expect(
      intentFromSessionEvent(
        session,
        event('turn/end', {
          reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'policy' } },
        }),
      ),
    ).toMatchObject({ detail: '被 hook 中止（policy）' })
    expect(
      intentFromSessionEvent(
        session,
        event('turn/end', { reason: { kind: 'crash-orphaned', reason: { message: '进程崩溃' } } }),
      ),
    ).toMatchObject({ detail: '异常中断（进程崩溃）' })
  })

  it('maps goal changes and skips non-notifying operations', () => {
    expect(
      intentFromSessionEvent(
        session,
        event('goal/change', {
          operation: 'complete',
          goal: { objective: '完成迁移', phase: 'complete' },
        }),
      ),
    ).toMatchObject({ kind: 'goal-changed', detail: '完成迁移-已完成', variant: 'success' })
    expect(
      intentFromSessionEvent(
        session,
        event('goal/change', {
          operation: 'block',
          goal: {
            objective: '完成迁移',
            phase: 'blocked',
            blockedReason: { message: '等待上游' },
          },
        }),
      ),
    ).toMatchObject({ detail: '完成迁移（等待上游）', variant: 'failure' })
    expect(intentFromSessionEvent(session, event('goal/change', { operation: 'clear' }))).toBeNull()
  })

  it('notifies only scheduled user messages', () => {
    expect(
      intentFromSessionEvent(
        session,
        event('user/message', {
          content: [{ type: 'text', text: '检查构建' }],
          source: { kind: 'schedule' },
        }),
      ),
    ).toMatchObject({ kind: 'schedule', detail: '检查构建' })
    expect(
      intentFromSessionEvent(
        session,
        event('user/message', {
          content: [
            {
              type: 'text',
              text: '[SCHEDULE REMINDER]\nreminder_prompt_json: "检查部署"',
            },
          ],
          source: { kind: 'schedule' },
        }),
      ),
    ).toMatchObject({ kind: 'schedule', detail: '检查部署' })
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

describe('intentFromSubagentEnd', () => {
  it('targets the parent session and names the child', () => {
    const intent = intentFromSubagentEnd(
      { parentSessionId: 'session-1', id: 'child-1', stopReason: 'completed' },
      facts,
    )
    expect(intent).toMatchObject({
      kind: 'subagent-end',
      sessionId: 'session-1',
      sessionTitle: '修复登录',
      detail: '调查日志已完成',
      variant: 'success',
    })
    expect(
      intentFromSubagentEnd(
        { parentSessionId: 'session-1', id: 'child-1', stopReason: 'error' },
        facts,
      ),
    ).toMatchObject({ detail: '调查日志:出错', variant: 'failure' })
    expect(
      intentFromSubagentEnd({ parentSessionId: 'session-1', id: 'child-1' }, facts),
    ).toMatchObject({ detail: '调查日志:未提供终止原因', variant: 'failure' })
  })

  it('skips an event with no session identity', () => {
    expect(intentFromSubagentEnd({}, facts)).toBeNull()
    expect(intentFromSubagentEnd(null, facts)).toBeNull()
  })
})

describe('persistent terminals', () => {
  it('notifies terminal start and close from tool events', async () => {
    const listeners: ((first: unknown, second?: unknown) => void)[] = []
    const ctx: SessionSource = {
      get: (name) => facts.get(name),
      on: (_event, listener) => {
        listeners.push(listener)
        return () => undefined
      },
      effect: (execute) => {
        execute()
        return () => undefined
      },
    }
    const notify = vi.fn(async () => ({ lane: 'browser' as const, delivered: true }))
    startSessions(ctx, { notify } as unknown as Notifier, logger)
    const send = (eventValue: Record<string, unknown>): void => {
      listeners[0]?.(session, eventValue)
    }
    send({
      type: 'tool/call',
      data: { callId: 'c1', name: 'terminal_open', arguments: '{"type":"shell","name":"main"}' },
    })
    send({
      type: 'tool/result',
      data: {
        message: {
          source: { kind: 'tool', callId: 'c1' },
          content: [{ type: 'text', text: 'started terminal session pty-1 (main) [type: shell]' }],
        },
      },
    })
    send({
      type: 'tool/call',
      data: { callId: 'c2', name: 'terminal_close', arguments: '{"sessionId":"pty-1"}' },
    })
    send({
      type: 'tool/result',
      data: {
        message: {
          source: { kind: 'tool', callId: 'c2' },
          content: [{ type: 'text', text: 'closed terminal session pty-1' }],
        },
      },
    })
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2))
    expect(notify.mock.calls[0]?.[0]).toMatchObject({
      kind: 'terminal',
      title: '🖥️ DSH 持久终端已启动',
      body: 'demo-project/修复登录:main已启动',
    })
    expect(notify.mock.calls[1]?.[0]).toMatchObject({
      kind: 'terminal',
      title: '🖥️ DSH 持久终端已终止',
      body: 'demo-project/修复登录:main已终止（已关闭）',
    })
  })
})

describe('startSessions', () => {
  it('subscribes once and forwards notifying events to the notifier', async () => {
    const listeners: ((first: unknown, second?: unknown) => void)[] = []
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
    expect(listeners).toHaveLength(2)

    listeners[0]?.(session, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: '全部通过' }] } },
    })
    expect(notify).not.toHaveBeenCalled()
    listeners[0]?.(session, event('turn/end', { reason: 'completed' }))
    listeners[0]?.(session, event('step/end'))
    listeners[1]?.({
      parentSessionId: 'session-1',
      id: 'child-1',
      stopReason: 'completed',
    })
    await vi.waitFor(() => {
      expect(notify).toHaveBeenCalledTimes(2)
    })
    const first = notify.mock.calls[0]?.[0] as { body: string; title: string }
    expect(first.title).toBe('✅ DSH 任务完成')
    expect(first.body).toContain('全部通过')
    expect(disposers).toHaveLength(1)
  })
})
