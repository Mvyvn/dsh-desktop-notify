// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * `POST /dnotify/pages/report`: page focus, visibility, session, runtime.
 *
 * The body is validated before it reaches the registry; a stale sequence is a
 * normal 200 with `accepted: false`, because a delayed request over a healthy
 * connection is not an error the page should retry.
 */

import { LIMITS } from '../../shared/contract.ts'
import type { LoggerLike, PeerScope, WebRouteLike } from '../dsh.ts'
import { type PageRegistry, parsePageId } from '../page-registry.ts'
import type { RateLimiter } from '../rate-limit.ts'
import { parsePageReport } from '../validation.ts'
import { isJsonContentType, parseJson, readBoundedBody, sendJson, sendProblem } from './http.ts'

/** Dependencies of the report route. */
export interface PageReportDeps {
  readonly registry: PageRegistry
  readonly limiter: RateLimiter
  readonly now: () => number
  readonly logger: LoggerLike
  readonly maxBodyBytes?: number
}

/** Build the page-report handler. */
export function createPageReportHandler(deps: PageReportDeps): WebRouteLike['handler'] {
  const maxBytes = deps.maxBodyBytes ?? LIMITS.requestBodyBytes
  return async (req, res, peer?: PeerScope) => {
    if (!isJsonContentType(req)) {
      sendProblem(res, 'body-invalid', '请求体必须是 application/json。', '/dnotify/pages/report')
      return
    }
    const body = await readBoundedBody(req, maxBytes)
    if (!body.ok) {
      if (body.reason === 'too-large') {
        sendProblem(res, 'body-too-large', '请求体超过 4 KiB。', '/dnotify/pages/report')
      } else {
        sendProblem(res, 'body-invalid', '请求体无法读取。', '/dnotify/pages/report')
      }
      return
    }
    const json = parseJson(body.text)
    if (!json.ok) {
      sendProblem(res, 'body-invalid', '请求体不是合法 JSON。', '/dnotify/pages/report')
      return
    }
    const parsed = parsePageReport(json.value)
    if (!parsed.ok) {
      deps.logger.debug({ route: 'pages-report', issue: parsed.message }, 'report.invalid')
      sendProblem(res, 'body-invalid', '请求体不符合 pages/report 契约。', '/dnotify/pages/report')
      return
    }

    const report = parsed.value
    const pageId = parsePageId(report.pageId)
    if (pageId === null) {
      sendProblem(res, 'body-invalid', 'pageId 格式不正确。', '/dnotify/pages/report')
      return
    }
    const decision = deps.limiter.take(`${peer?.id ?? 'anonymous'}:${pageId}`, deps.now())
    if (!decision.allowed) {
      res.setHeader('retry-after', String(decision.retryAfterSec))
      sendProblem(res, 'rate-limited', '上报过于频繁。', '/dnotify/pages/report')
      return
    }

    const result = deps.registry.report(pageId, report)
    // A page that lost a stream it once held — or that says it had one before
    // this host process started — cannot receive deliveries; the client's own
    // retries are spent, so the answer asks for a rebuild. A page that never
    // streamed and does not claim a prior stream is still connecting, or was
    // never able to, and is not asked here.
    const page = deps.registry.get(pageId)
    const reconnect =
      page?.streams === 0 && (page.hasStreamed || report.resume === true)
        ? { stream: 'reconnect' as const }
        : {}
    if (!result.accepted) {
      sendJson(res, 200, { accepted: false, reason: result.reason, ...reconnect })
      return
    }
    if (result.inconsistent) deps.logger.warn({ pageId }, 'report.inconsistent')
    sendJson(res, 200, { accepted: true, ...reconnect })
  }
}
