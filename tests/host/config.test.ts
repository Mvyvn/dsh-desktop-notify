// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/host/config.ts'
import { DEFAULT_KIND_SETTINGS, kindSettingOf, NOTIFICATION_KINDS } from '../../src/shared/kinds.ts'

function volatile<T>(read: () => T): { get(): T } {
  return { get: read }
}

describe('live plugin config', () => {
  it('reads volatile fields through the accepted wrappers on every access', () => {
    let browser = true
    let native = true
    let silence: 'session' | 'tab' | 'never' = 'session'
    let debug = false
    let api = true
    let types: unknown = DEFAULT_KIND_SETTINGS

    const config = parseConfig({
      browser: volatile(() => browser),
      native: volatile(() => native),
      silence: volatile(() => silence),
      debug: volatile(() => debug),
      api: volatile(() => api),
      types: volatile(() => types),
    })

    expect(config.browser).toBe(true)
    expect(config.native).toBe(true)
    expect(config.silence).toBe('session')
    expect(config.debug).toBe(false)
    expect(config.api).toBe(true)
    expect(kindSettingOf(config.kindSettings, 'turn-end')).toEqual({
      kind: 'turn-end',
      enabled: true,
      silence: 'session',
    })

    browser = false
    native = false
    silence = 'never'
    debug = true
    api = false
    types = [{ kind: 'turn-end', enabled: false, silence: 'never' }]

    expect(config.browser).toBe(false)
    expect(config.native).toBe(false)
    expect(config.silence).toBe('never')
    expect(config.debug).toBe(true)
    expect(config.api).toBe(false)
    expect(kindSettingOf(config.kindSettings, 'turn-end')).toEqual({
      kind: 'turn-end',
      enabled: false,
      silence: 'never',
    })
    expect(kindSettingOf(config.kindSettings, 'job-settled')).toEqual({
      kind: 'job-settled',
      enabled: false,
      silence: 'never',
    })
  })

  it('accepts the legacy master switch without gating delivery', () => {
    const config = parseConfig({ enabled: false })
    expect(config.browser).toBe(true)
    expect(config.native).toBe(true)
    expect(kindSettingOf(config.kindSettings, 'turn-end').enabled).toBe(true)
  })

  it('normalizes a partial types array to one row per kind', () => {
    const config = parseConfig({
      types: [{ kind: 'job-settled', enabled: false }],
    })
    expect(config.kindSettings).toHaveLength(NOTIFICATION_KINDS.length)
    expect(kindSettingOf(config.kindSettings, 'job-settled')).toEqual({
      kind: 'job-settled',
      enabled: false,
      silence: 'session',
    })
    expect(kindSettingOf(config.kindSettings, 'turn-end')).toEqual({
      kind: 'turn-end',
      enabled: true,
      silence: 'session',
    })
  })

  it('carries v2 per-kind settings onto the v3 kinds that survived', () => {
    const config = parseConfig({
      types: [
        { kind: 'jobs', enabled: false, silence: 'tab' },
        { kind: 'startup', enabled: false, silence: 'never' },
      ],
    })
    expect(kindSettingOf(config.kindSettings, 'job-settled')).toEqual({
      kind: 'job-settled',
      enabled: false,
      silence: 'tab',
    })
    expect(kindSettingOf(config.kindSettings, 'turn-end')).toEqual({
      kind: 'turn-end',
      enabled: true,
      silence: 'session',
    })
  })

  it('lets an explicit v3 row win over its v2 alias', () => {
    const config = parseConfig({
      types: [
        { kind: 'jobs', enabled: false, silence: 'tab' },
        { kind: 'job-settled', enabled: true, silence: 'session' },
      ],
    })
    expect(kindSettingOf(config.kindSettings, 'job-settled')).toEqual({
      kind: 'job-settled',
      enabled: true,
      silence: 'session',
    })
  })

  it('keeps the startup brief at never silence regardless of a stored row', () => {
    const config = parseConfig({
      types: [{ kind: 'startup', enabled: true, silence: 'session' }],
    })
    expect(kindSettingOf(config.kindSettings, 'startup')).toEqual({
      kind: 'startup',
      enabled: true,
      silence: 'never',
    })
  })

  it('rejects a malformed types row instead of hiding the typo', () => {
    expect(() => parseConfig({ types: [{ kind: 'turn-end', enabled: 'yes' }] })).toThrow(
      /invalid config: types/,
    )
  })
})
