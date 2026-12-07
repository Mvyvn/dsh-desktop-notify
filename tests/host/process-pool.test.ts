// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { ProcessPool } from '../../src/host/native/process-pool.ts'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const brief = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

describe('ProcessPool', () => {
  it('runs at most maxActive tasks at once and passes the result through', async () => {
    const pool = new ProcessPool({ maxActive: 2, maxQueued: 4, queueWaitMs: 1_000 })
    let running = 0
    let peak = 0
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        pool.run(async () => {
          running += 1
          peak = Math.max(peak, running)
          await brief(5)
          running -= 1
          return index
        }),
      ),
    )
    expect(peak).toBe(2)
    expect(results.map((result) => (result.kind === 'ran' ? result.value : -1))).toEqual([
      0, 1, 2, 3, 4, 5,
    ])
    expect(pool.stats).toEqual({ active: 0, queued: 0, dropped: 0 })
  })

  it('refuses work beyond the queue instead of growing without bound', async () => {
    const gate = deferred()
    const pool = new ProcessPool({ maxActive: 1, maxQueued: 1, queueWaitMs: 1_000 })
    const first = pool.run(() => gate.promise)
    const second = pool.run(() => gate.promise)
    const third = await pool.run(() => gate.promise)
    expect(third).toEqual({ kind: 'dropped', reason: 'saturated' })
    expect(pool.stats).toEqual({ active: 1, queued: 1, dropped: 1 })
    gate.resolve()
    await expect(first).resolves.toEqual({ kind: 'ran', value: undefined })
    await expect(second).resolves.toEqual({ kind: 'ran', value: undefined })
    expect(pool.stats.dropped).toBe(1)
  })

  it('drops a waiter whose deadline passes before a slot frees', async () => {
    const gate = deferred()
    const pool = new ProcessPool({ maxActive: 1, maxQueued: 2, queueWaitMs: 10 })
    const running = pool.run(() => gate.promise)
    const queued = await pool.run(() => gate.promise)
    expect(queued).toEqual({ kind: 'dropped', reason: 'timeout' })
    gate.resolve()
    await running
    expect(pool.stats).toEqual({ active: 0, queued: 0, dropped: 1 })
  })

  it('drops queued work and refuses new work after close', async () => {
    const gate = deferred()
    const pool = new ProcessPool({ maxActive: 1, maxQueued: 2, queueWaitMs: 1_000 })
    const running = pool.run(() => gate.promise)
    const queued = pool.run(() => gate.promise)
    pool.close()
    await expect(queued).resolves.toEqual({ kind: 'dropped', reason: 'closed' })
    gate.resolve()
    await expect(running).resolves.toEqual({ kind: 'ran', value: undefined })
    await expect(pool.run(async () => 1)).resolves.toEqual({ kind: 'dropped', reason: 'closed' })
  })

  it('releases a slot after a task throws', async () => {
    const pool = new ProcessPool({ maxActive: 1, maxQueued: 0, queueWaitMs: 1_000 })
    await expect(
      pool.run(async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    await expect(pool.run(async () => 7)).resolves.toEqual({ kind: 'ran', value: 7 })
    expect(pool.stats.active).toBe(0)
  })
})
