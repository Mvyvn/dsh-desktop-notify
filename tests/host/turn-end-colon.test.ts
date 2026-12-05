// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { buildNotification } from '../../src/domain/notification.ts'
import type { SessionFacts } from '../../src/host/sessions.ts'
import { intentFromSessionEvent } from '../../src/host/sessions.ts'

const session = { id: 'session-1', header: { cwd: 'D:/Program/demo-project' } }
const sentence = '已按 4 处文案改完，并分别重写进最早引入这些文案的提交里，没有新增提交'

function completed(text: string) {
  const facts: SessionFacts = {
    get(name) {
      return name === 'sessionTitle' ? { get: () => ({ title: '测试会话' }) } : undefined
    },
    lastOutput: () => text,
  }
  return intentFromSessionEvent(
    session,
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    facts,
  )
}

describe('completed turn quoted output', () => {
  it('omits a trailing full-width colon from the body', () => {
    const intent = completed(`${sentence}：`)
    expect(intent).toMatchObject({ detail: sentence })
    if (intent === null) throw new Error('expected a notification intent')
    expect(buildNotification(intent).body).toBe(`demo-project/测试会话:${sentence}`)
  })

  it('omits a trailing ascii colon', () => {
    expect(completed('done:')).toMatchObject({ detail: 'done' })
  })

  it('keeps an internal colon', () => {
    expect(completed('第一段：构建通过')).toMatchObject({ detail: '第一段：构建通过' })
  })

  it('falls back when the paragraph is only a colon', () => {
    expect(completed('：')).toMatchObject({ detail: '任务已完成' })
  })
})
