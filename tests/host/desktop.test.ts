// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { runtimeFromProfile } from '../../src/host/desktop.ts'

describe('runtimeFromProfile', () => {
  it('reads the profile name and trusts only the two runtime names', () => {
    expect(runtimeFromProfile({ name: 'desktop' })).toBe('desktop')
    expect(runtimeFromProfile({ name: 'web' })).toBe('web')
    expect(runtimeFromProfile({ name: 'other' })).toBeNull()
  })

  it('ignores missing or malformed profile facts', () => {
    expect(runtimeFromProfile(undefined)).toBeNull()
    expect(runtimeFromProfile(null)).toBeNull()
    expect(runtimeFromProfile('desktop')).toBeNull()
    expect(runtimeFromProfile({})).toBeNull()
  })
})
