// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { buildSelfCheck, type SelfCheckInput } from '../../src/host/self-check.ts'

const good: SelfCheckInput = {
  version: '3.0.0-rc.0',
  dshVersion: '0.2.2-rc.5',
  tokenDegraded: false,
  routeCount: 7,
  expectedRoutes: 7,
  swAsset: true,
  nativeBackend: 'win32-toast',
  nativeAvailable: true,
  entryUrl: true,
}

describe('buildSelfCheck', () => {
  it('passes when every fact is healthy', () => {
    const result = buildSelfCheck(good)
    expect(result.ok).toBe(true)
    expect(result.checks.map((check) => check.name)).toEqual([
      'version',
      'dsh-version',
      'token-key',
      'routes',
      'service-worker',
      'native',
      'entry-url',
    ])
  })

  it('fails on a degraded key or a missing worker', () => {
    expect(buildSelfCheck({ ...good, tokenDegraded: true }).ok).toBe(false)
    expect(buildSelfCheck({ ...good, swAsset: false }).ok).toBe(false)
    expect(buildSelfCheck({ ...good, routeCount: 6 }).ok).toBe(false)
  })

  it('reports optional capability gaps without failing the whole check', () => {
    const result = buildSelfCheck({
      ...good,
      dshVersion: 'unknown',
      nativeBackend: 'none',
      nativeAvailable: false,
      entryUrl: false,
    })
    expect(result.ok).toBe(true)
    expect(result.checks.find((check) => check.name === 'native')?.ok).toBe(false)
    expect(result.checks.find((check) => check.name === 'entry-url')?.ok).toBe(false)
  })
})
