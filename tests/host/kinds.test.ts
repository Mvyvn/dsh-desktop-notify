// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_KIND_SETTINGS,
  isFixedNeverSilence,
  kindSettingOf,
  NOTIFICATION_KINDS,
  normalizeKindSettings,
} from '../../src/shared/kinds.ts'

describe('notification kinds', () => {
  it('offers the question and denied rows the v2 profile used', () => {
    expect(NOTIFICATION_KINDS).toContain('question')
    expect(NOTIFICATION_KINDS).toContain('denied')
    expect(NOTIFICATION_KINDS).toHaveLength(12)
    expect(new Set(NOTIFICATION_KINDS).size).toBe(NOTIFICATION_KINDS.length)
  })

  it('maps the v2 ask row to the question kind, not to approval', () => {
    const settings = normalizeKindSettings([{ kind: 'ask', enabled: false }])
    expect(kindSettingOf(settings, 'question').enabled).toBe(false)
    expect(kindSettingOf(settings, 'approval-asked').enabled).toBe(true)
  })

  it('maps the v2 denied row to the denied kind', () => {
    const settings = normalizeKindSettings([{ kind: 'denied', enabled: false }])
    expect(kindSettingOf(settings, 'denied').enabled).toBe(false)
  })

  it('keeps startup silent never and every other kind silent by session', () => {
    expect(DEFAULT_KIND_SETTINGS).toHaveLength(12)
    expect(isFixedNeverSilence('startup')).toBe(true)
    expect(isFixedNeverSilence('question')).toBe(false)
    const settings = normalizeKindSettings([{ kind: 'startup', enabled: true, silence: 'tab' }])
    expect(kindSettingOf(settings, 'startup').silence).toBe('never')
    expect(kindSettingOf(settings, 'question').silence).toBe('session')
  })
})
