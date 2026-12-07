// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { parseAck, parsePageReport } from '../../src/host/validation.ts'

const validReport = {
  pageId: 'p_0123456789abcdef',
  seq: 1,
  focused: true,
  visibility: 'visible',
  sessionId: 'session-a',
  path: '/',
  runtime: 'web',
}

describe('parsePageReport', () => {
  it('accepts a complete report and defaults the runtime', () => {
    const withoutRuntime = {
      pageId: validReport.pageId,
      seq: validReport.seq,
      focused: validReport.focused,
      visibility: validReport.visibility,
      sessionId: validReport.sessionId,
      path: validReport.path,
    }
    const result = parsePageReport(withoutRuntime)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.runtime).toBe('web')
  })

  it('rejects unknown fields, bad ids, and negative sequences', () => {
    expect(parsePageReport({ ...validReport, extra: true }).ok).toBe(false)
    expect(parsePageReport({ ...validReport, pageId: 'p_short' }).ok).toBe(false)
    expect(parsePageReport({ ...validReport, seq: -1 }).ok).toBe(false)
    expect(parsePageReport({ ...validReport, sessionId: null }).ok).toBe(true)
  })

  it('takes the liveness beat flag and defaults it to a user event', () => {
    const beat = parsePageReport({ ...validReport, beat: true })
    expect(beat.ok).toBe(true)
    if (beat.ok) expect(beat.value.beat).toBe(true)
    const plain = parsePageReport(validReport)
    expect(plain.ok).toBe(true)
    if (plain.ok) expect(plain.value.beat).toBe(false)
    expect(parsePageReport({ ...validReport, beat: 'yes' }).ok).toBe(false)
  })
})

describe('parseAck', () => {
  const validAck = {
    clickId: 'c_0123456789abcdef',
    deliveryId: 'd_0123456789abcdef',
    entry: 'browser-sw',
    result: 'navigated',
  }

  it('accepts a minimal ack', () => {
    const result = parseAck(validAck)
    expect(result.ok).toBe(true)
    if (result.ok) expect('detail' in result.value).toBe(false)
  })

  it('keeps a provided detail and rejects unknown results', () => {
    const result = parseAck({ ...validAck, detail: 'session' })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.detail).toBe('session')
    expect(parseAck({ ...validAck, result: 'exploded' }).ok).toBe(false)
  })
})
