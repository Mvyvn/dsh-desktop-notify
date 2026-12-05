// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * `POST /dnotify/ack`: the click result the browser line reports.
 *
 * The route is idempotent by `clickId`: a retry after a lost response, or the
 * page and the worker both reporting the same click, is answered 204 without a
 * second ledger row. The in-memory set is bounded and only suppresses
 * duplicates for the current process life, which is the lifetime a click can
 * span.
 */

import { type AckReport, LIMITS } from '../../shared/contract.ts'
import type { LoggerLike, PeerScope, WebRouteLike } from '../dsh.ts'
import type { RateLimiter } from '../rate-limit.ts'
import { parseAck } from '../validation.ts'
import { isJsonContentType, parseJson, readBoundedBody, sendEmpty, sendProblem } from './http.ts'

/** How many click ids are remembered for idempotency. */
const DEDUPE_LIMIT = 256

/** Dependencies of the ack route. */
export interface AckDeps {
  readonly limiter: RateLimiter
  readonly now: () => number
  readonly logger: LoggerLike
  readonly onAck: (ack: AckReport, peer: PeerScope | undefined, receivedAtMs: number) => void
  readonly maxBodyBytes?: number
}

/** Build the acknowledgement handler. */
export function createAckHandler(deps: AckDeps): WebRouteLike['handler'] {
  const seen = new Set<string>()
  const maxBytes = deps.maxBodyBytes ?? LIMITS.requestBodyBytes

  const remember = (clickId: string): boolean => {
    if (seen.has(clickId)) return false
    seen.add(clickId)
    if (seen.size > DEDUPE_LIMIT) {
      const oldest = seen.values().next()
      if (!oldest.done) seen.delete(oldest.value)
    }
    return true
  }

  return async (req, res, peer?: PeerScope) => {
    if (!isJsonContentType(req)) {
      sendProblem(res, 'body-invalid', '请求体必须是 application/json。', '/dnotify/ack')
      return
    }
    const body = await readBoundedBody(req, maxBytes)
    if (!body.ok) {
      if (body.reason === 'too-large') {
        sendProblem(res, 'body-too-large', '请求体超过 4 KiB。', '/dnotify/ack')
      } else {
        sendProblem(res, 'body-invalid', '请求体无法读取。', '/dnotify/ack')
      }
      return
    }
    const json = parseJson(body.text)
    if (!json.ok) {
      sendProblem(res, 'body-invalid', '请求体不是合法 JSON。', '/dnotify/ack')
      return
    }
    const parsed = parseAck(json.value)
    if (!parsed.ok) {
      deps.logger.debug({ route: 'ack', issue: parsed.message }, 'ack.invalid')
      sendProblem(res, 'body-invalid', '请求体不符合 ack 契约。', '/dnotify/ack')
      return
    }

    if (!remember(parsed.value.clickId)) {
      sendEmpty(res, 204)
      return
    }
    const decision = deps.limiter.take(peer?.id ?? 'anonymous', deps.now())
    if (!decision.allowed) {
      res.setHeader('retry-after', String(decision.retryAfterSec))
      sendProblem(res, 'rate-limited', '回报过于频繁。', '/dnotify/ack')
      return
    }
    deps.onAck(parsed.value, peer, deps.now())
    sendEmpty(res, 204)
  }
}
