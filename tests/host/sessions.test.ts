// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import { buildNotification } from '../../src/domain/notification.ts'
import type { LoggerLike } from '../../src/host/dsh.ts'
import type { Notifier } from '../../src/host/notifier.ts'
import type { SessionFacts, SessionSource } from '../../src/host/sessions.ts'
import {
  deniedIntentFromDecision,
  intentFromSessionEvent,
  intentFromSubagentEnd,
  plainText,
  questionIntentFromPtc,
  questionIntentFromRequest,
  startSessions,
  turnEndText,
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
      detail: '[工具]等待你的确认',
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

  it('reads session facts only for an event that notifies', () => {
    let titleReads = 0
    const counting: SessionFacts = {
      ...facts,
      get(name) {
        if (name !== 'sessionTitle') return facts.get?.(name)
        return {
          get: () => {
            titleReads += 1
            return { title: '修复登录' }
          },
        }
      },
    }
    expect(intentFromSessionEvent(session, event('step/end'), counting)).toBeNull()
    expect(titleReads).toBe(0)
    expect(intentFromSessionEvent(session, event('turn/end'), counting)).not.toBeNull()
    expect(titleReads).toBe(1)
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
    ).toMatchObject({ detail: '错误（boom）' })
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

describe('session lineage', () => {
  const parent = { id: 'parent-1', header: { cwd: 'D:/Program/demo-project', title: '母会话' } }
  const child = {
    id: 'child-1',
    header: { cwd: 'D:/Program/demo-project', parentSession: 'parent-1', origin: 'subagent' },
  }
  const fork = {
    id: 'fork-1',
    header: { cwd: 'D:/Program/demo-project', parentSession: 'parent-1', title: '分叉' },
  }
  const lineage: SessionFacts = {
    get(name) {
      if (name === 'sessions') {
        return {
          get: (id: string) => [parent, child, fork].find((candidate) => candidate.id === id),
        }
      }
      if (name === 'sessionTitle') {
        return {
          get: (target: unknown) => {
            const header = (target as { header?: { title?: string } }).header
            return header?.title === undefined ? undefined : { title: header.title }
          },
        }
      }
      return undefined
    },
  }

  it('keeps a forked session on its own title and deep link', () => {
    expect(intentFromSessionEvent(fork, event('turn/end'), lineage)).toMatchObject({
      sessionId: 'fork-1',
      sessionTitle: '分叉',
    })
  })

  it('reports a subagent through the session that spawned it', () => {
    expect(intentFromSessionEvent(child, event('compaction/end'), lineage)).toMatchObject({
      sessionId: 'parent-1',
      sessionTitle: '母会话',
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
      sessionTitle: '修复登录/调查日志',
      detail: '已完成',
      variant: 'success',
    })
    expect(
      intentFromSubagentEnd(
        { parentSessionId: 'session-1', id: 'child-1', stopReason: 'error' },
        facts,
      ),
    ).toMatchObject({ detail: '出错', variant: 'failure' })
    expect(
      intentFromSubagentEnd({ parentSessionId: 'session-1', id: 'child-1' }, facts),
    ).toMatchObject({ detail: '未提供终止原因', variant: 'failure' })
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
    const options: unknown[] = []
    const disposers: (() => void)[] = []
    const ctx: SessionSource = {
      on: (_event, listener, value) => {
        listeners.push(listener)
        options.push(value)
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
    expect(listeners).toHaveLength(3)
    // A root listener only sees the agent-scoped question waterfall when the
    // subscription is global, and must run before the answerer that claims it.
    expect(options[2]).toEqual({ global: true, prepend: true })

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

  it('announces one prompt once across the waterfall and a PTC dispatch', async () => {
    const listeners: ((...args: unknown[]) => unknown)[] = []
    const ctx: SessionSource = {
      on: (_event, listener) => {
        listeners.push(listener as (...args: unknown[]) => unknown)
        return () => undefined
      },
      effect: (execute) => {
        execute()
        return () => undefined
      },
    }
    const notify = vi.fn(async () => ({ lane: 'silent' as const, delivered: false }))
    startSessions(ctx, { notify } as unknown as Notifier, logger)
    expect(listeners).toHaveLength(3)

    const answer = listeners[2]?.(
      { agent: { session }, questions: [{ question: '继续部署吗？' }] },
      () => Promise.resolve('answered'),
    )
    expect(answer).toBeInstanceOf(Promise)
    expect(notify).toHaveBeenCalledTimes(1)
    const first = notify.mock.calls[0]?.[0] as { title: string; body: string }
    expect(first.title).toBe('❓ DSH 等待你的回答')
    expect(first.body).toContain('继续部署吗？')

    listeners[0]?.(session, {
      type: 'tool/ptc-dispatch',
      data: {
        name: 'ask_user_question',
        arguments: JSON.stringify({ questions: [{ question: '继续部署吗？' }] }),
      },
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('reports an immediately rejected approval and ignores a human rejection', async () => {
    const listeners: ((...args: unknown[]) => unknown)[] = []
    const ctx: SessionSource = {
      on: (_event, listener) => {
        listeners.push(listener as (...args: unknown[]) => unknown)
        return () => undefined
      },
      effect: (execute) => {
        execute()
        return () => undefined
      },
    }
    const notify = vi.fn(async () => ({ lane: 'silent' as const, delivered: false }))
    startSessions(ctx, { notify } as unknown as Notifier, logger)

    listeners[0]?.(session, {
      type: 'approval/asked',
      data: { id: 'a1', toolName: 'bash', reason: '写入工作区' },
    })
    expect(notify).toHaveBeenCalledTimes(1)
    listeners[0]?.(session, { type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } })
    expect(notify).toHaveBeenCalledTimes(2)
    const denied = notify.mock.calls[1]?.[0] as { title: string; body: string }
    expect(denied.title).toBe('🚫 DSH 操作被自动拒绝')
    expect(denied.body).toContain('[bash]写入工作区')
  })
})

describe('turn end wording', () => {
  it('names a live error separately from a crash-orphaned turn', () => {
    expect(turnEndText({ kind: 'error', error: { message: 'boom' } })).toBe('错误（boom）')
    expect(turnEndText({ kind: 'crash-orphaned', reason: { message: 'ENOSPC' } })).toBe(
      '异常中断（ENOSPC）',
    )
  })

  it('keeps a specific reason for every other ending', () => {
    expect(turnEndText({ kind: 'max-tokens' })).toBe('达到输出 token 上限')
    expect(turnEndText({ kind: 'blocked' })).toBe('回合被阻塞')
    expect(turnEndText({ kind: 'interrupted' })).toBe('异常中断（服务重启）')
    expect(turnEndText({ kind: 'forked' })).toBe('异常中断（分叉时回合未结束）')
    expect(turnEndText({ kind: 'mystery' })).toBe('未知错误（mystery）')
  })

  it('falls back to the error code when no message exists', () => {
    expect(turnEndText({ kind: 'error', error: { code: 'UNKNOWN' } })).toBe('错误（UNKNOWN）')
  })
})

describe('question intent', () => {
  it('reads the first question without its header', () => {
    expect(
      questionIntentFromRequest(
        { agent: { session }, questions: [{ id: 'q', header: '部署', question: '现在发布吗？' }] },
        facts,
      ),
    ).toMatchObject({ kind: 'question', detail: '现在发布吗？', sessionId: 'session-1' })
  })

  it('bounds a question before it is retained for dedupe', () => {
    const intent = questionIntentFromRequest(
      { agent: { session }, questions: [{ question: '😀'.repeat(2_000) }] },
      facts,
    )
    expect(intent).not.toBeNull()
    expect(Array.from(intent?.detail ?? '')).toHaveLength(500)
  })

  it('reads a run_code sub-dispatch payload with JSON arguments', () => {
    expect(
      questionIntentFromPtc(
        session,
        {
          name: 'ask_user_question',
          arguments: JSON.stringify({ questions: [{ question: '继续？' }] }),
        },
        facts,
      ),
    ).toMatchObject({ kind: 'question', detail: '继续？' })
    expect(questionIntentFromPtc(session, { name: 'bash', arguments: '{}' }, facts)).toBeNull()
  })
})

describe('denied intent', () => {
  it('reports a rejection that follows its ask immediately', () => {
    const pending = new Map([['a1', { tool: 'bash', reason: '写入文件', at: 1_000 }]])
    expect(
      deniedIntentFromDecision(session, { id: 'a1', outcome: 'rejected' }, pending, 1_010, facts),
    ).toMatchObject({ kind: 'denied', detail: '[bash]写入文件' })
    expect(pending.size).toBe(0)
  })

  it('ignores a human rejection and a non-rejection outcome', () => {
    const late = new Map([['a1', { tool: 'bash', reason: null, at: 1_000 }]])
    expect(
      deniedIntentFromDecision(session, { id: 'a1', outcome: 'rejected' }, late, 5_000, facts),
    ).toBeNull()
    const granted = new Map([['a2', { tool: 'bash', reason: null, at: 1_000 }]])
    expect(
      deniedIntentFromDecision(
        session,
        { id: 'a2', outcome: 'allowed-once' },
        granted,
        1_001,
        facts,
      ),
    ).toBeNull()
  })
})

describe('plainText', () => {
  it('removes headings, list markers, emphasis, links and fences', () => {
    expect(plainText('## 结论\n\n- **构建** 通过')).toBe('结论\n\n构建 通过')
    expect(plainText('见 [日志](https://example.com/a) 与 `npm test`')).toBe('见 日志 与 npm test')
    expect(plainText('```bash\nnpm run verify\n```')).toBe('npm run verify')
  })

  it('keeps snake_case identifiers and flattens table rows', () => {
    expect(plainText('use my_tool_name please')).toBe('use my_tool_name please')
    expect(plainText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a b\n\n1 2')
  })
})
