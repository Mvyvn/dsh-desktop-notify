// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * One SSE stream per page.
 *
 * A new stream for the same page replaces the old one: the old response
 * receives `bye: replaced` and is ended, so a duplicated tab cannot keep a
 * ghost delivery target alive. Writes are bounded — when the socket applies
 * backpressure the hub buffers a small queue and refuses the frame that would
 * exceed it, so `send()` reports a dropped delivery instead of silently
 * evicting one that was already counted as delivered.
 *
 * The 25-second comment is a transport keepalive, not a state poll: it writes
 * one SSE comment and reschedules itself, and it is cleared with the stream.
 */

import type { ServerResponse } from 'node:http'
import { type Delivery, LIMITS, type NavigateCommand } from '../shared/contract.ts'

/** Frame ceiling for one SSE event, from the protocol. */
const MAX_FRAME_BYTES = 8 * 1024

interface Connection {
  readonly res: ServerResponse
  readonly onClose: (() => void) | undefined
  timer: NodeJS.Timeout | undefined
  blocked: boolean
  readonly queue: string[]
  closed: boolean
}

/** Options for a hub; all timings are injectable for tests. */
export interface SseHubOptions {
  readonly now?: () => number
  readonly pingMs?: number
  readonly queueDepth?: number
}

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/** The per-page stream registry. */
export class SseHub {
  private readonly connections = new Map<string, Connection>()
  private readonly now: () => number
  private readonly pingMs: number
  private readonly queueDepth: number
  private droppedFrames = 0
  private deliveryCounter = 0

  constructor(options: SseHubOptions = {}) {
    this.now = options.now ?? Date.now
    this.pingMs = options.pingMs ?? LIMITS.ssePingMs
    this.queueDepth = options.queueDepth ?? LIMITS.sseQueueDepth
  }

  /** Open (or replace) the stream for one page. */
  open(pageId: string, res: ServerResponse, onClose?: () => void): void {
    const existing = this.connections.get(pageId)
    if (existing !== undefined) this.close(pageId, 'replaced')

    res.statusCode = 200
    res.setHeader('content-type', 'text/event-stream; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('connection', 'keep-alive')
    res.setHeader('x-accel-buffering', 'no')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')

    const connection: Connection = {
      res,
      onClose,
      timer: undefined,
      blocked: false,
      queue: [],
      closed: false,
    }
    this.connections.set(pageId, connection)

    res.on('close', () => {
      this.drop(pageId, connection)
    })
    res.on('drain', () => {
      if (connection.closed) return
      connection.blocked = false
      this.flush(connection)
    })

    this.write(
      connection,
      frame('hello', {
        pageId,
        serverTimeMs: this.now(),
        deliverySeq: this.deliveryCounter,
      }),
    )
    this.schedulePing(connection)
  }

  /** Send one delivery; false means the page has no stream or the frame was dropped. */
  send(pageId: string, delivery: Delivery): boolean {
    return this.sendFrame(pageId, 'deliver', delivery, true)
  }

  /** Ask an open page to select a target without showing a notification. */
  sendNavigate(pageId: string, command: NavigateCommand): boolean {
    return this.sendFrame(pageId, 'navigate', command, false)
  }

  private sendFrame(
    pageId: string,
    event: string,
    data: unknown,
    countsAsDelivery: boolean,
  ): boolean {
    const connection = this.connections.get(pageId)
    if (connection === undefined || connection.closed) return false
    const body = frame(event, data)
    if (Buffer.byteLength(body, 'utf8') > MAX_FRAME_BYTES) return false
    const accepted = this.write(connection, body)
    if (accepted && countsAsDelivery) this.deliveryCounter += 1
    return accepted
  }

  /** End one stream with a reason. */
  close(pageId: string, reason: 'replaced' | 'shutdown'): void {
    const connection = this.connections.get(pageId)
    if (connection === undefined) return
    this.connections.delete(pageId)
    this.finish(connection, reason)
  }

  /** End every stream, for plugin disposal. */
  closeAll(reason: 'replaced' | 'shutdown'): void {
    for (const pageId of [...this.connections.keys()]) this.close(pageId, reason)
  }

  /** Number of open streams. */
  get size(): number {
    return this.connections.size
  }

  /** Frames dropped because a page stopped reading. */
  get dropped(): number {
    return this.droppedFrames
  }

  /** Highest delivery sequence written to any stream. */
  get deliverySeq(): number {
    return this.deliveryCounter
  }

  private write(connection: Connection, body: string): boolean {
    if (connection.closed) return false
    if (connection.blocked) return this.enqueue(connection, body)
    try {
      if (connection.res.write(body)) return true
      connection.blocked = true
      return true
    } catch {
      this.finish(connection)
      return false
    }
  }

  private enqueue(connection: Connection, body: string): boolean {
    if (connection.queue.length >= this.queueDepth) {
      // The caller counts this frame as dropped; keeping the queued ones means
      // every frame reported as delivered really does reach the socket.
      this.droppedFrames += 1
      return false
    }
    connection.queue.push(body)
    return true
  }

  private flush(connection: Connection): void {
    while (!connection.closed && !connection.blocked && connection.queue.length > 0) {
      const body = connection.queue.shift()
      if (body === undefined) return
      try {
        if (!connection.res.write(body)) connection.blocked = true
      } catch {
        this.finish(connection)
        return
      }
    }
  }

  private schedulePing(connection: Connection): void {
    connection.timer = setTimeout(() => {
      connection.timer = undefined
      if (connection.closed) return
      // A keepalive comment is only useful while the client is reading. Writing
      // it into the delivery queue during backpressure would evict a frame that
      // matters, so a blocked stream waits for the next interval.
      if (!connection.blocked) this.write(connection, ': ping\n\n')
      if (connection.closed) return
      this.schedulePing(connection)
    }, this.pingMs)
    connection.timer.unref?.()
  }

  /** The socket closed under us; forget the stream without writing. */
  private drop(pageId: string, connection: Connection): void {
    if (this.connections.get(pageId) === connection) this.connections.delete(pageId)
    this.finish(connection)
  }

  /** Mark closed, clear the keepalive, notify the registry, and end the response. */
  private finish(connection: Connection, reason?: 'replaced' | 'shutdown'): void {
    if (connection.closed) return
    connection.closed = true
    if (connection.timer !== undefined) {
      clearTimeout(connection.timer)
      connection.timer = undefined
    }
    const { res } = connection
    if (!res.writableEnded && !res.destroyed) {
      try {
        if (reason !== undefined) res.write(frame('bye', { reason }))
        res.end()
      } catch {
        res.destroy()
      }
    }
    connection.onClose?.()
  }
}
