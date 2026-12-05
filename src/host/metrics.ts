// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Lifetime counters exposed by `/status`.
 *
 * Counters are diagnostics, not the ledger: they never leave the process and a
 * restart resets them. The class is injected, never a module singleton.
 */

import type { CounterSnapshot } from '../shared/contract.ts'

type CounterName = 'deliveries' | 'browser' | 'native' | 'clicks' | 'dropped'

/** Mutable counters with an immutable snapshot. */
export class Metrics {
  private readonly counts: Record<CounterName, number> = {
    deliveries: 0,
    browser: 0,
    native: 0,
    clicks: 0,
    dropped: 0,
  }

  /** Increment one counter. */
  increment(name: CounterName, by = 1): void {
    this.counts[name] += by
  }

  /** Current values. */
  snapshot(): CounterSnapshot {
    return { ...this.counts }
  }
}
