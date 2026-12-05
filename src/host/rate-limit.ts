// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Fixed-window counters for the OS and data entrances.
 *
 * Counters live in process memory: they exist to stop an accidental loop or a
 * hostile local page, not to survive a restart. The table is bounded and
 * evicts the least recently used key so arbitrary keys cannot grow it.
 */

/** One window policy. */
export interface RateLimitPolicy {
  readonly windowMs: number
  readonly limit: number
}

/** One decision. */
export interface RateLimitDecision {
  readonly allowed: boolean
  /** Whole seconds until the window resets; meaningful when refused. */
  readonly retryAfterSec: number
}

/** A bounded fixed-window limiter. */
export interface RateLimiter {
  take(key: string, nowMs: number): RateLimitDecision
  readonly size: number
}

interface Counter {
  windowStartMs: number
  count: number
}

const DEFAULT_MAX_KEYS = 256

/** Create a limiter with the given policy. */
export function createRateLimiter(
  policy: RateLimitPolicy,
  maxKeys: number = DEFAULT_MAX_KEYS,
): RateLimiter {
  if (!Number.isFinite(policy.windowMs) || policy.windowMs <= 0) {
    throw new RangeError('rate limit window must be positive')
  }
  if (!Number.isInteger(policy.limit) || policy.limit <= 0) {
    throw new RangeError('rate limit count must be a positive integer')
  }
  const counters = new Map<string, Counter>()

  return {
    get size() {
      return counters.size
    },

    take(key, nowMs) {
      let counter = counters.get(key)
      if (counter !== undefined) {
        counters.delete(key)
        if (nowMs - counter.windowStartMs >= policy.windowMs) {
          counter = { windowStartMs: nowMs, count: 0 }
        }
      } else {
        if (counters.size >= maxKeys) {
          const oldest = counters.keys().next()
          if (!oldest.done) counters.delete(oldest.value)
        }
        counter = { windowStartMs: nowMs, count: 0 }
      }

      if (counter.count >= policy.limit) {
        counters.set(key, counter)
        const remainingMs = counter.windowStartMs + policy.windowMs - nowMs
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)) }
      }
      counter.count += 1
      counters.set(key, counter)
      return { allowed: true, retryAfterSec: 0 }
    },
  }
}
