// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Shared admission steps for the two OS-facing entrances.
 *
 * Both `/click` and `/activate` are anonymous at the framework layer, so the
 * handler proves the capability token, then applies the per-address rate
 * limit. The token is never echoed in a problem body or a log field.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RateLimitDecision } from '../rate-limit.ts'
import type { TokenVerification } from '../token.ts'
import { requestUrl, sendProblem } from './http.ts'

/** Read `?t=` from the request target. */
export function readToken(req: IncomingMessage): string | null {
  const value = requestUrl(req).searchParams.get('t')
  return value === null || value.length === 0 ? null : value
}

/** Turn a failed verification into the protocol problem. */
export function rejectToken(
  res: ServerResponse,
  verification: Exclude<TokenVerification, { ok: true }>,
  instance: string,
): void {
  if (verification.reason === 'token-expired') {
    sendProblem(res, 'token-expired', '该通知已超过 24 小时，请从 DSH 内重新打开目标。', instance)
    return
  }
  if (verification.reason === 'token-reused') {
    sendProblem(res, 'token-reused', '该通知已经打开过，令牌只能使用一次。', instance)
    return
  }
  if (verification.reason === 'token-store-failed') {
    sendProblem(
      res,
      'token-store-unavailable',
      '点击记录暂不可用，未执行任何操作，请稍后重试。',
      instance,
    )
    return
  }
  sendProblem(res, 'token-invalid', '通知令牌无效。', instance)
}

/** Refuse a rate-limited request with `Retry-After`. */
export function rejectRateLimited(
  res: ServerResponse,
  decision: RateLimitDecision,
  instance: string,
): void {
  res.setHeader('retry-after', String(decision.retryAfterSec))
  sendProblem(res, 'rate-limited', '请求过于频繁。', instance)
}

/** Stable key for a request without an authenticated Peer. */
export function remoteKey(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown'
}
