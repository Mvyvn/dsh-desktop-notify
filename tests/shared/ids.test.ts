// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import {
  asClickId,
  asDeliveryId,
  asPageId,
  isClickId,
  isDeliveryId,
  isPageId,
  makeClickId,
  makeDeliveryId,
  makePageId,
} from '../../src/shared/ids.ts'

const zero = (): number => 0
const high = (): number => 0.999999

describe('branded ids', () => {
  it('generates fixed-shape ids', () => {
    expect(makePageId(zero)).toBe('p_0000000000000000')
    expect(makeDeliveryId(zero)).toBe('d_0000000000000000')
    expect(makeClickId(zero)).toBe('c_0000000000000000')
    expect(isPageId(makePageId(high))).toBe(true)
    expect(isDeliveryId(makeDeliveryId(high))).toBe(true)
    expect(isClickId(makeClickId(high))).toBe(true)
  })

  it('parses only its own id kind', () => {
    expect(asPageId('p_0123456789abcdef')).toBe('p_0123456789abcdef')
    expect(asPageId('p_0123')).toBeNull()
    expect(asPageId('d_0123456789abcdef')).toBeNull()
    expect(asDeliveryId('d_0123456789abcdef')).toBe('d_0123456789abcdef')
    expect(asClickId('c_0123456789abcdef')).toBe('c_0123456789abcdef')
    expect(asClickId('p_0123456789abcdef')).toBeNull()
  })

  it('rejects uppercase and out-of-range characters', () => {
    expect(isPageId('p_0123456789ABCDEF')).toBe(false)
    expect(isPageId('p_0123456789abcde')).toBe(false)
    expect(isPageId('p_0123456789abcdef0')).toBe(false)
  })
})
