// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import {
  buildNotification,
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
