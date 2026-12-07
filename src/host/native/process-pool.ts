// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * A bounded gate in front of child processes that are started per request.
 *
 * A loop that calls a notification API is not a hostile assumption: any plugin
 * sharing the host can do it, and each Windows toast is a PowerShell process.
 * The pool caps how many run at once, how many may wait, and how long a waiter
 * may wait, and reports every refusal as a value instead of throwing.
 *
 * Waiting is a deadline, not a queue position: a toast that could not start
 * within `queueWaitMs` is stale by the time a slot frees, so dropping it is
 * both cheaper and more honest than showing it late.
 */

/** What happened to one submitted task. */
export type PoolResult<T> =
  | { readonly kind: 'ran'; readonly value: T }
  | { readonly kind: 'dropped'; readonly reason: PoolDropReason }

/** Why a task never ran. */
export type PoolDropReason = 'saturated' | 'timeout' | 'closed'

/** Live counts, for logs and tests. */
export interface PoolStats {
  readonly active: number
  readonly queued: number
  readonly dropped: number
}

/** Construction options. */
export interface ProcessPoolOptions {
  readonly maxActive: number
  readonly maxQueued: number
  readonly queueWaitMs: number
}

interface Waiter {
  settled: boolean
  timer: ReturnType<typeof setTimeout>
  readonly resolve: (value: 'run' | PoolDropReason) => void
}

type Admission = 'run' | PoolDropReason

/** The limiter itself. */
export class ProcessPool {
  private readonly maxActive: number
  private readonly maxQueued: number
  private readonly queueWaitMs: number
  private readonly waiters: Waiter[] = []
  private active = 0
  private dropped = 0
  private closed = false

  constructor(options: ProcessPoolOptions) {
    this.maxActive = Math.max(1, Math.floor(options.maxActive))
    this.maxQueued = Math.max(0, Math.floor(options.maxQueued))
    this.queueWaitMs = Math.max(0, Math.floor(options.queueWaitMs))
  }

  /** Run `task`, or report why it never started. Never throws on refusal. */
  async run<T>(task: () => Promise<T>): Promise<PoolResult<T>> {
    const admission = await this.acquire()
    if (admission !== 'run') return { kind: 'dropped', reason: admission }
    try {
      return { kind: 'ran', value: await task() }
    } finally {
      this.release()
    }
  }

  /** Refuse new work and drop everything still waiting. */
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const waiter of [...this.waiters]) this.settle(waiter, 'closed')
  }

  /** Current counts. */
  get stats(): PoolStats {
    return { active: this.active, queued: this.waiters.length, dropped: this.dropped }
  }

  private acquire(): Promise<Admission> {
    if (this.closed) {
      this.dropped += 1
      return Promise.resolve('closed')
    }
    if (this.active < this.maxActive) {
      this.active += 1
      return Promise.resolve('run')
    }
    if (this.waiters.length >= this.maxQueued) {
      this.dropped += 1
      return Promise.resolve('saturated')
    }
    return new Promise((resolve) => {
      const waiter: Waiter = {
        settled: false,
        timer: undefined as unknown as ReturnType<typeof setTimeout>,
        resolve,
      }
      waiter.timer = setTimeout(() => {
        this.settle(waiter, 'timeout')
      }, this.queueWaitMs)
      waiter.timer.unref?.()
      this.waiters.push(waiter)
    })
  }

  /** Resolve one waiter exactly once, adjusting the counters it belongs to. */
  private settle(waiter: Waiter, value: Admission): void {
    if (waiter.settled) return
    waiter.settled = true
    clearTimeout(waiter.timer)
    const index = this.waiters.indexOf(waiter)
    if (index >= 0) this.waiters.splice(index, 1)
    if (value === 'run') this.active += 1
    else this.dropped += 1
    waiter.resolve(value)
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1)
    const next = this.waiters[0]
    if (next !== undefined) this.settle(next, 'run')
  }
}
