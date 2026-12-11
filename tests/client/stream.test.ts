// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import {
  createEventStream,
  createSseParser,
  parseDelivery,
  type SseMessage,
} from '../../src/client/event-stream.ts'
import type { Delivery } from '../../src/shared/contract.ts'

class FakeTarget {
  private readonly listeners = new Map<string, Set<() => void>>()

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

class FakeDocument extends FakeTarget {
  visibilityState: 'visible' | 'hidden' = 'visible'
}

class FakeWindow extends FakeTarget {}

const encoder = new TextEncoder()

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

function validDelivery(): Delivery {
  return {
    deliveryId: 'd_0123456789abcdef',
    target: { kind: 'session', sessionId: 'session-a' },
    title: '标题',
    body: '正文',
    tag: 'ddn:d_0123456789abcdef',
    createdAtMs: 1,
    deepLink: 'http://127.0.0.1:3080/#dsh-notify=session%3Asession-a',
  }
}

describe('createSseParser', () => {
  it('parses events split across chunks and ignores comments', () => {
    const messages: SseMessage[] = []
    const parser = createSseParser((message) => messages.push(message))
    parser.push(': ping\n\n')
    parser.push('event: del')
    parser.push('iver\ndata: {"a":1}\n\n')
    parser.push('data: line-one\ndata: line-two\n\n')
    expect(messages).toEqual([
      { event: 'deliver', data: '{"a":1}' },
      { event: 'message', data: 'line-one\nline-two' },
    ])
  })

  it('treats CRLF as a frame boundary', () => {
    const messages: SseMessage[] = []
    createSseParser((message) => messages.push(message)).push('event: x\r\ndata: 1\r\n\r\n')
    expect(messages).toEqual([{ event: 'x', data: '1' }])
  })

  it('reports a comment-only block as one keepalive tick', () => {
    const messages: SseMessage[] = []
    const ping = vi.fn()
    const parser = createSseParser((message) => messages.push(message), ping)
    parser.push(': ping\n\n')
    parser.push(': keepalive\n\n')
    // A frame that carries data is not a tick even when it has a comment.
    parser.push(': note\nevent: deliver\ndata: {}\n\n')
    expect(ping).toHaveBeenCalledTimes(2)
    expect(messages).toEqual([{ event: 'deliver', data: '{}' }])
  })
})

describe('parseDelivery', () => {
  it('accepts a complete delivery', () => {
    const delivery = validDelivery()
    expect(parseDelivery(delivery)).toEqual(delivery)
  })

  it('rejects a missing field and a malformed target', () => {
    const withoutTitle = { ...validDelivery() } as Record<string, unknown>
    delete withoutTitle.title
    expect(parseDelivery(withoutTitle)).toBeNull()
    expect(
      parseDelivery({ ...validDelivery(), target: { kind: 'session', sessionId: 'bad id' } }),
    ).toBeNull()
    expect(
      parseDelivery({ ...validDelivery(), target: { kind: 'url', url: 'javascript:alert(1)' } }),
    ).toBeNull()
  })
})

describe('createEventStream', () => {
  it('delivers frames, reports state, and disposes', async () => {
    const document = new FakeDocument()
    const window = new FakeWindow()
    const deliveries: Delivery[] = []
    const hello = vi.fn()
    const states: string[] = []
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          streamOf(
            `event: hello\ndata: {"pageId":"p_0123456789abcdef","serverTimeMs":1,"deliverySeq":0}\n\n`,
            `event: deliver\ndata: ${JSON.stringify(validDelivery())}\n\n`,
          ),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    )

    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: document as unknown as Document,
      window: window as unknown as Window,
      onDelivery: (delivery) => deliveries.push(delivery),
      onHello: hello,
      onState: (state) => states.push(state),
      retryDelayMs: 60_000,
    })
    stream.start()

    await vi.waitFor(() => {
      expect(deliveries).toHaveLength(1)
      expect(states).toContain('open')
    })
    expect(hello).toHaveBeenCalledTimes(1)
    expect(deliveries[0]).toEqual(validDelivery())
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('pageId=p_0123456789abcdef')

    stream.dispose()
  })

  it('forwards a keepalive frame to the page', async () => {
    const ping = vi.fn()
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf(': ping\n\nevent: bye\ndata: {"reason":"shutdown"}\n\n'), {
          status: 200,
        }),
    )
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      onPing: ping,
      retryDelayMs: 60_000,
    })
    stream.start()
    await vi.waitFor(() => {
      expect(ping).toHaveBeenCalledTimes(1)
    })
    stream.dispose()
  })

  it('reconnects after a shutdown bye once the host comes back', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return new Response(streamOf('event: bye\ndata: {"reason":"shutdown"}\n\n'), {
          status: 200,
        })
      }
      return new Response(
        streamOf(
          'event: hello\ndata: {"pageId":"p_0123456789abcdef","serverTimeMs":1,"deliverySeq":0}\n\n',
        ),
        { status: 200 },
      )
    })
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      retryDelayMs: 5,
    })
    stream.start()
    await vi.waitFor(
      () => {
        expect(fetchImpl).toHaveBeenCalledTimes(2)
      },
      { timeout: 3_000 },
    )
    stream.dispose()
  })

  it('does not retry after a replacement bye', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf('event: bye\ndata: {"reason":"replaced"}\n\n'), { status: 200 }),
    )
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      retryDelayMs: 5,
    })
    stream.start()
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    stream.reconnect()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    stream.dispose()
  })

  it('reports a shutdown bye to the page', async () => {
    const reasons: string[] = []
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf('event: bye\ndata: {"reason":"shutdown"}\n\n'), { status: 200 }),
    )
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      onBye: (reason) => reasons.push(reason),
      retryDelayMs: 60_000,
    })
    stream.start()
    await vi.waitFor(() => {
      expect(reasons).toEqual(['shutdown'])
    })
    stream.dispose()
  })

  it('reconnects immediately when the browser comes back online', async () => {
    const document = new FakeDocument()
    const window = new FakeWindow()
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) return new Response(null, { status: 503 })
      return new Response(
        streamOf(
          'event: hello\ndata: {"pageId":"p_0123456789abcdef","serverTimeMs":1,"deliverySeq":0}\n\n',
        ),
        {
          status: 200,
        },
      )
    })
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: document as unknown as Document,
      window: window as unknown as Window,
      onDelivery: () => undefined,
      retryDelayMs: 60_000,
    })
    stream.start()
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })
    window.emit('online')
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    })
    stream.dispose()
  })

  it('keeps retrying with the ladder well past the old nine-second window', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(async () => new Response(null, { status: 503 }))
      const stream = createEventStream({
        pageId: 'p_0123456789abcdef',
        fetchImpl: fetchImpl as unknown as typeof fetch,
        document: new FakeDocument() as unknown as Document,
        window: new FakeWindow() as unknown as Window,
        onDelivery: () => undefined,
      })
      stream.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchImpl).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(fetchImpl).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(fetchImpl).toHaveBeenCalledTimes(4)
      // 1s + 2s + 5s + 10s = 18s, beyond the old three-attempt ceiling.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchImpl).toHaveBeenCalledTimes(5)
      stream.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rebuilds the stream on the host request while it is still retrying', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 503 }))
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      retryDelaysMs: [5, 5, 5, 5, 5, 5],
    })
    stream.start()
    await vi.waitFor(() => {
      expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(6)
    })
    const before = fetchImpl.mock.calls.length
    stream.reconnect()
    await vi.waitFor(() => {
      expect(fetchImpl.mock.calls.length).toBeGreaterThan(before)
    })
    stream.dispose()
  })

  it('does not resurrect a stream replaced by another tab', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf('event: bye\ndata: {"reason":"replaced"}\n\n'), { status: 200 }),
    )
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: new FakeDocument() as unknown as Document,
      window: new FakeWindow() as unknown as Window,
      onDelivery: () => undefined,
      retryDelayMs: 5,
    })
    stream.start()
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    stream.reconnect()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    stream.dispose()
  })

  it('registers its transport listeners once across repeated starts', async () => {
    const document = new FakeDocument()
    const window = new FakeWindow()
    const fetchImpl = vi.fn(async () => new Response(null, { status: 503 }))
    const stream = createEventStream({
      pageId: 'p_0123456789abcdef',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      document: document as unknown as Document,
      window: window as unknown as Window,
      onDelivery: () => undefined,
      retryDelayMs: 60_000,
    })
    stream.start()
    stream.start()
    expect(window.count('online')).toBe(1)
    expect(document.count('visibilitychange')).toBe(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    stream.dispose()
    expect(window.count('online')).toBe(0)
    expect(document.count('visibilitychange')).toBe(0)
  })
})
