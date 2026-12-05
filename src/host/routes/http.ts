// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * HTTP helpers shared by every route.
 *
 * Responses carry the same defensive headers, problems use RFC 9457, and the
 * body reader refuses anything past the protocol ceiling before parsing it.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  LIMITS,
  PROBLEM_BASE,
  PROBLEM_CODES,
  type Problem,
  type ProblemCode,
} from '../../shared/contract.ts'

/** Apply the headers every dynamic response carries. */
export function applyCommonHeaders(res: ServerResponse): void {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
}

/** Send a JSON response. */
export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.statusCode = status
  applyCommonHeaders(res)
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(body)
}

/** Send one RFC 9457 problem. */
export function sendProblem(
  res: ServerResponse,
  code: ProblemCode,
  detail: string,
  instance: string,
): void {
  const meta = PROBLEM_CODES[code]
  const problem: Problem = {
    type: `${PROBLEM_BASE}${code}`,
    title: meta.title,
    status: meta.status,
    detail,
    instance,
  }
  const body = JSON.stringify(problem)
  res.statusCode = meta.status
  applyCommonHeaders(res)
  res.setHeader('content-type', 'application/problem+json; charset=utf-8')
  res.end(body)
}

/** Send a bodyless response with the common headers. */
export function sendEmpty(res: ServerResponse, status: number): void {
  res.statusCode = status
  applyCommonHeaders(res)
  res.end()
}

/** Send 405 with the one method a route accepts. */
export function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  res.statusCode = 405
  applyCommonHeaders(res)
  res.setHeader('allow', allow)
  res.end()
}

/** Read one header value; Node lowercases incoming names. */
export function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  return Array.isArray(value) ? value[0] : value
}

/** Method check that tolerates a missing method (never matches). */
export function isMethod(req: IncomingMessage, method: string): boolean {
  return req.method === method
}

/** Request URL resolved against a placeholder origin; only path/query are read. */
export function requestUrl(req: IncomingMessage): URL {
  try {
    return new URL(String(req.url), 'http://placeholder.invalid')
  } catch {
    return new URL('/', 'http://placeholder.invalid')
  }
}

/** Whether the request declares itself as this plugin's own script. */
export function hasClientHeader(req: IncomingMessage): boolean {
  return headerValue(req, CLIENT_HEADER) === CLIENT_HEADER_VALUE
}

/**
 * Same-origin check for data routes.
 *
 * A missing `Origin` is accepted (same-origin GETs may omit it); a present but
 * different origin, or `Sec-Fetch-Site: cross-site`, is rejected.
 */
export function isSameOrigin(req: IncomingMessage): boolean {
  if (headerValue(req, 'sec-fetch-site') === 'cross-site') return false
  const origin = headerValue(req, 'origin')
  if (origin === undefined || origin === '') return true
  const host = headerValue(req, 'host')
  if (host === undefined || host === '') return false
  return origin === `http://${host}` || origin === `https://${host}`
}

/** Whether the body declares JSON as its media type. */
export function isJsonContentType(req: IncomingMessage): boolean {
  const value = headerValue(req, 'content-type')
  return value !== undefined && value.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
}

/** A body read outcome. */
export type BodyRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'too-large' | 'unreadable' }

/**
 * Collect a bounded UTF-8 body. The stream is drained after an overflow so the
 * refusal is a readable response instead of a socket reset.
 */
export async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number = LIMITS.requestBodyBytes,
): Promise<BodyRead> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.byteLength
      if (size > maxBytes) {
        req.resume()
        return { ok: false, reason: 'too-large' }
      }
      chunks.push(chunk)
    }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  return { ok: true, text: Buffer.concat(chunks, size).toString('utf8') }
}

/** Parse a JSON body; a non-JSON body is a validation failure, not an exception. */
export function parseJson(
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}
