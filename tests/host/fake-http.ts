// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** Minimal HTTP fakes for route-level tests. */

import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** A response that records status, headers, and body. */
export class FakeResponse extends EventEmitter {
  statusCode = 0
  readonly headers = new Map<string, string>()
  body = ''
  writableEnded = false
  destroyed = false

  setHeader(name: string, value: string | number): this {
    this.headers.set(name.toLowerCase(), String(value))
    return this
  }

  write(chunk: string): boolean {
    this.body += chunk
    return true
  }

  end(chunk?: string | Uint8Array): void {
    if (chunk !== undefined) {
      this.body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    }
    this.writableEnded = true
  }

  destroy(): void {
    this.destroyed = true
  }

  asResponse(): ServerResponse {
    return this as unknown as ServerResponse
  }
}

/** A request with the fields the handlers read. */
export function fakeRequest(options: {
  url: string
  method?: string
  headers?: Record<string, string>
  remoteAddress?: string
  body?: string
}): IncomingMessage & { body: string } {
  const request = {
    url: options.url,
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    body: options.body ?? '',
    resume: () => undefined,
    async *[Symbol.asyncIterator]() {
      if (options.body !== undefined && options.body.length > 0) {
        yield Buffer.from(options.body, 'utf8')
      }
    },
  }
  return request as unknown as IncomingMessage & { body: string }
}
