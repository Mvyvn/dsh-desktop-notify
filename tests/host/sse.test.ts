// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SseHub } from '../../src/host/sse-channel.ts'
import type { Delivery } from '../../src/shared/contract.ts'
import { makePageId } from '../../src/shared/ids.ts'

class FakeResponse extends EventEmitter {
  statusCode = 0
  readonly headers = new Map<string, string>()
  readonly chunks: string[] = []
  writableEnded = false
  destroyed = false
  shouldBlock = false

  setHeader(name: string, value: string | number): this {
    this.headers.set(name.toLowerCase(), String(value))
    return this
  }

  write(chunk: string): boolean {
    if (this.destroyed) throw new Error('socket destroyed')
    this.chunks.push(chunk)
    return !this.shouldBlock
  }

  end(): void {
    this.writableEnded = true
    this.emit('close')
  }

  destroy(): void {
    this.destroyed = true
    this.emit('close')
  }
}

const pageId = makePageId(() => 0xab / 256)

function response(): FakeResponse & ServerResponse {
  return new FakeResponse() as FakeResponse & ServerResponse
}

function dataOf(frame: string): unknown {
  const line = frame.split('\n').find((candidate) => candidate.startsWith('data: '))
  if (line === undefined) throw new Error(`no data line in ${frame}`)
  return JSON.parse(line.slice('data: '.length))
}

function delivery(n: number): Delivery {
  return {
    deliveryId: `d_${String(n).padStart(16, '0')}`,
    target: { kind: 'session', sessionId: 'session-a' },
    title: 't',
    body: 'b',
    tag: `ddn:d_${String(n).padStart(16, '0')}`,
    createdAtMs: 1,
    deepLink: 'http://127.0.0.1:3080/#dsh-notify=session%3Asession-a',
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('SseHub', () => {
  it('opens with the protocol headers and a hello frame', () => {
    const hub = new SseHub({ now: () => 1234, pingMs: 60_000 })
    const res = response()
    hub.open(pageId, res)
    expect(res.statusCode).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-accel-buffering')).toBe('no')
    expect(res.chunks[0]).toContain('event: hello')
    expect(dataOf(res.chunks[0] as string)).toEqual({ pageId, serverTimeMs: 1234, deliverySeq: 0 })
    expect(hub.size).toBe(1)
    hub.closeAll('shutdown')
  })

  it('writes deliveries in order and advances the sequence', () => {
    const hub = new SseHub({ pingMs: 60_000 })
    const res = response()
    hub.open(pageId, res)
    expect(hub.send(pageId, delivery(1))).toBe(true)
    expect(hub.send(pageId, delivery(2))).toBe(true)
    expect(hub.deliverySeq).toBe(2)
    const delivered = res.chunks.filter((frame) => frame.includes('event: deliver'))
    expect(delivered).toHaveLength(2)
    expect(dataOf(delivered[0] as string)).toEqual(delivery(1))
    hub.closeAll('shutdown')
  })

  it('replaces a duplicate stream and ends the old one with bye', () => {
    const hub = new SseHub({ pingMs: 60_000 })
    const first = response()
    const second = response()
    const closed = vi.fn()
    hub.open(pageId, first, closed)
    hub.open(pageId, second)
    expect(closed).toHaveBeenCalledTimes(1)
    expect(first.chunks.some((frame) => frame.includes('event: bye'))).toBe(true)
    expect(first.writableEnded).toBe(true)
    expect(hub.size).toBe(1)
    hub.closeAll('shutdown')
    expect(second.chunks.some((frame) => frame.includes('event: bye'))).toBe(true)
  })

  it('buffers bounded frames under backpressure and refuses the overflow', () => {
    const hub = new SseHub({ pingMs: 60_000, queueDepth: 2 })
    const res = response()
    res.shouldBlock = true
    hub.open(pageId, res)
    expect(hub.send(pageId, delivery(1))).toBe(true)
    expect(hub.send(pageId, delivery(2))).toBe(true)
    // The frame that would overflow the queue is refused, so the caller can
    // count it as a dropped delivery instead of losing a queued one quietly.
    expect(hub.send(pageId, delivery(3))).toBe(false)
    expect(hub.dropped).toBe(1)
    expect(hub.deliverySeq).toBe(2)
    res.shouldBlock = false
    res.emit('drain')
    const delivered = res.chunks.filter((frame) => frame.includes('event: deliver'))
    expect(delivered).toHaveLength(2)
    expect(dataOf(delivered[0] as string)).toEqual(delivery(1))
    expect(dataOf(delivered[1] as string)).toEqual(delivery(2))
    hub.closeAll('shutdown')
  })

  it('refuses a delivery for a page with no stream', () => {
    const hub = new SseHub({ pingMs: 60_000 })
    expect(hub.send(pageId, delivery(1))).toBe(false)
  })

  it('writes one keepalive comment per interval and stops after close', () => {
    vi.useFakeTimers()
    const hub = new SseHub({ pingMs: 1_000 })
    const res = response()
    hub.open(pageId, res)
    const before = res.chunks.length
    vi.advanceTimersByTime(1_000)
    expect(res.chunks.slice(before)).toEqual([': ping\n\n'])
    hub.closeAll('shutdown')
    const afterClose = res.chunks.length
    vi.advanceTimersByTime(5_000)
    expect(res.chunks).toHaveLength(afterClose)
  })

  it('skips the keepalive while the socket is applying backpressure', () => {
    vi.useFakeTimers()
    const hub = new SseHub({ pingMs: 1_000, queueDepth: 1 })
    const res = response()
    res.shouldBlock = true
    hub.open(pageId, res)
    const before = res.chunks.length
    vi.advanceTimersByTime(1_000)
    // The ping is neither written nor queued: it must not push a delivery out.
    expect(res.chunks).toHaveLength(before)
    expect(hub.dropped).toBe(0)
    res.shouldBlock = false
    res.emit('drain')
    vi.advanceTimersByTime(1_000)
    expect(res.chunks.at(-1)).toBe(': ping\n\n')
    hub.closeAll('shutdown')
  })

  it('detaches when the socket closes', () => {
    const hub = new SseHub({ pingMs: 60_000 })
    const res = response()
    const closed = vi.fn()
    hub.open(pageId, res, closed)
    res.destroy()
    expect(hub.size).toBe(0)
    expect(closed).toHaveBeenCalledTimes(1)
  })
})
