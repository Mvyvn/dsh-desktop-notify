// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { createRateLimiter } from '../../src/host/rate-limit.ts'

describe('createRateLimiter', () => {
  it('allows up to the limit inside one window', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, limit: 2 })
    expect(limiter.take('k', 0)).toEqual({ allowed: true, retryAfterSec: 0 })
    expect(limiter.take('k', 1)).toEqual({ allowed: true, retryAfterSec: 0 })
    expect(limiter.take('k', 2)).toEqual({ allowed: false, retryAfterSec: 60 })
  })

  it('resets at the window boundary', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, limit: 1 })
    expect(limiter.take('k', 0).allowed).toBe(true)
    expect(limiter.take('k', 59_999).allowed).toBe(false)
    expect(limiter.take('k', 60_000).allowed).toBe(true)
  })

  it('keeps keys independent and reports the remaining wait', () => {
    const limiter = createRateLimiter({ windowMs: 10_000, limit: 1 })
    expect(limiter.take('a', 0).allowed).toBe(true)
    expect(limiter.take('b', 0).allowed).toBe(true)
    expect(limiter.take('a', 4_000)).toEqual({ allowed: false, retryAfterSec: 6 })
  })

  it('evicts the least recently used key at the table bound', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, limit: 1 }, 2)
    limiter.take('a', 0)
    limiter.take('b', 0)
    limiter.take('a', 1)
    expect(limiter.size).toBe(2)
    expect(limiter.take('c', 2).allowed).toBe(true)
    expect(limiter.size).toBe(2)
    expect(limiter.take('b', 3).allowed).toBe(true)
  })

  it('rejects a malformed policy', () => {
    expect(() => createRateLimiter({ windowMs: 0, limit: 1 })).toThrow(RangeError)
    expect(() => createRateLimiter({ windowMs: 1, limit: 0 })).toThrow(RangeError)
  })
})
