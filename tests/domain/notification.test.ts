// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import {
  buildNotification,
  locationPrefix,
  NOTIFICATION_KINDS,
  type NotificationEvent,
  normalizeText,
  truncateCodePoints,
} from '../../src/domain/notification.ts'
import { LIMITS } from '../../src/shared/contract.ts'

const base: NotificationEvent = {
  kind: 'turn-end',
  sessionId: 'session-a',
  sessionTitle: '重构通知链',
  detail: null,
}

describe('buildNotification', () => {
  it('produces bounded text for every kind', () => {
    for (const kind of NOTIFICATION_KINDS) {
      const intent = buildNotification({ ...base, kind })
      expect(intent.kind).toBe(kind)
      expect(intent.title.length).toBeGreaterThan(0)
      expect(intent.body.length).toBeGreaterThan(0)
      expect(Array.from(intent.title).length).toBeLessThanOrEqual(LIMITS.titleCodePoints)
      expect(Array.from(intent.body).length).toBeLessThanOrEqual(LIMITS.bodyCodePoints)
    }
  })

  it('targets the session when the event belongs to one', () => {
    expect(buildNotification(base).target).toEqual({ kind: 'session', sessionId: 'session-a' })
    expect(buildNotification({ ...base, sessionId: null }).target).toEqual({ kind: 'none' })
  })

  it('includes the host detail after the template sentence', () => {
    const intent = buildNotification({ ...base, detail: '耗时 12 秒' })
    expect(intent.body).toContain('耗时 12 秒')
    expect(intent.body).toContain('重构通知链')
  })

  it('keeps emoji in the fixed title and the session text', () => {
    const intent = buildNotification({ ...base, sessionTitle: '🔧 重构通知链' })
    expect(intent.title).toContain('✅')
    expect(intent.body).toContain('🔧')
  })

  it('uses the v2 workspace/session prefix and never invents 会话', () => {
    const named = buildNotification({
      ...base,
      workspace: 'demo-project',
      sessionTitle: '修复登录',
      detail: 'npm test已完成',
    })
    expect(named.body).toBe('demo-project/修复登录:npm test已完成')

    const anonymous = buildNotification({
      ...base,
      sessionTitle: null,
      workspace: null,
      kind: 'job-settled',
      detail: 'npm test已完成',
    })
    expect(anonymous.body).toBe('npm test已完成')
    expect(anonymous.body).not.toContain('会话')
    expect(locationPrefix(null, null)).toBe('')
    expect(locationPrefix('demo', null)).toBe('demo')
  })

  it('uses the kind fallback when the host has no detail', () => {
    expect(buildNotification(base).body).toBe('重构通知链:任务已完成')
    expect(buildNotification({ ...base, kind: 'job-settled' }).body).toBe(
      '重构通知链:后台任务已结束',
    )
  })

  it('matches the v2 body table', () => {
    const at = { ...base, workspace: 'demo', sessionTitle: '修复登录', detail: 'npm test失败' }
    expect(buildNotification({ ...at, kind: 'job-settled', variant: 'failure' }).body).toBe(
      'demo/修复登录:npm test失败',
    )
    expect(buildNotification({ ...at, kind: 'team-task', detail: '写文档' }).body).toBe(
      'demo/修复登录:写文档',
    )
    expect(buildNotification({ ...at, kind: 'subagent-end', detail: '调查日志:出错' }).body).toBe(
      'demo/修复登录:调查日志:出错',
    )
    expect(
      buildNotification({ ...at, kind: 'goal-changed', detail: '迁移（等待上游）' }).body,
    ).toBe('demo/修复登录:迁移（等待上游）')
  })

  it('matches the v2 title table for multi-state kinds', () => {
    expect(buildNotification({ ...base, kind: 'turn-end', variant: 'failure' }).title).toBe(
      '⛔ DSH 会话终止',
    )
    expect(buildNotification({ ...base, kind: 'team-task', variant: 'success' }).title).toBe(
      '✅ DSH 团队任务已完成',
    )
    expect(buildNotification({ ...base, kind: 'subagent-end', variant: 'failure' }).title).toBe(
      '⏹️ DSH 后台子代理终止',
    )
    expect(buildNotification({ ...base, kind: 'subagent-end', variant: 'success' }).title).toBe(
      '🤖 DSH 后台子代理已完成',
    )
    expect(buildNotification({ ...base, kind: 'compaction-end' }).title).toBe('🗜️ DSH 上下文已压缩')
    expect(buildNotification({ ...base, kind: 'goal-changed', variant: 'failure' }).title).toBe(
      '🎯 DSH 目标已阻塞',
    )
  })

  it('collapses control characters and whitespace to one line', () => {
    const intent = buildNotification({
      ...base,
      sessionTitle: ' a\u0000b\n\tc ',
      detail: 'x\u007fy',
    })
    const forbidden = (text: string): boolean =>
      Array.from(text).some((character) => {
        const code = character.codePointAt(0) ?? 0
        return code < 0x20 || code === 0x7f
      })
    expect(forbidden(intent.body)).toBe(false)
    expect(intent.body).toContain('a b c')
    expect(intent.body).toContain('x y')
  })

  it('truncates by code point without splitting a surrogate pair', () => {
    const intent = buildNotification({ ...base, sessionTitle: '😀'.repeat(600) })
    expect(Array.from(intent.body).length).toBeLessThanOrEqual(LIMITS.bodyCodePoints)
    expect(intent.body.isWellFormed()).toBe(true)
  })
})

describe('text helpers', () => {
  it('normalizeText keeps ordinary text intact', () => {
    expect(normalizeText('  a  b  ')).toBe('a b')
  })

  it('truncateCodePoints appends one ellipsis when cutting', () => {
    expect(truncateCodePoints('abcdef', 3)).toBe('ab…')
    expect(truncateCodePoints('abc', 3)).toBe('abc')
    expect(truncateCodePoints('abcdef', 0)).toBe('')
  })
})
