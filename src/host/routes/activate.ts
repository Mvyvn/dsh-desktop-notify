// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * `POST /dnotify/activate`: the protocol forwarder entrance.
 *
 * The forwarder only posts; the host decides whether to deliver to an open
 * page or to launch the authenticated deep link. On the desktop runtime the
 * shell window is raised first and the target is delivered over SSE, because
 * `dsh://open` carries no session parameter.
 */

import type { AckResult, Runtime } from '../../shared/contract.ts'
import type { Activator } from '../activator.ts'
import type { WebRouteLike } from '../dsh.ts'
import type { ClickRecord } from '../ledger.ts'
import type { RateLimiter } from '../rate-limit.ts'
import type { TokenService } from '../token.ts'
import { readToken, rejectRateLimited, rejectToken, remoteKey } from './admission.ts'
import { sendJson, sendProblem } from './http.ts'

/** Dependencies of the activate route. */
export interface ActivateRouteDeps {
  readonly token: TokenService
  readonly activator: Activator
  readonly limiter: RateLimiter
  readonly runtime: () => Runtime
  readonly now: () => number
  /** Diagnostic sink for a click this entrance handled. */
  readonly recordClick?: (row: ClickRecord) => void
}

/** Build the activate handler. */
export function createActivateHandler(deps: ActivateRouteDeps): WebRouteLike['handler'] {
  return async (req, res) => {
    // The forwarder sends no meaningful body; drain it so the socket can be
    // reused instead of waiting for the client to finish writing.
    req.resume()
    const raw = readToken(req)
    if (raw === null) {
      sendProblem(res, 'token-invalid', '缺少通知令牌。', '/dnotify/activate')
      return
    }
    const verified = deps.token.verify(raw)
    if (!verified.ok) {
      rejectToken(res, verified, '/dnotify/activate')
      return
    }
    const decision = deps.limiter.take(remoteKey(req), deps.now())
    if (!decision.allowed) {
      rejectRateLimited(res, decision, '/dnotify/activate')
      return
    }
    // Single-use: reserve the token before the forwarder can cause a launch or
    // a delivery, and return the reservation when nothing was reached.
    const claimed = deps.token.consume(raw)
    if (!claimed.ok) {
      rejectToken(res, claimed, '/dnotify/activate')
      return
    }
    const release = (): void => {
      deps.token.release(claimed.claims.jti)
    }

    let outcome: Awaited<ReturnType<Activator['activate']>>
    try {
      outcome = await deps.activator.activate(claimed.target, 'protocol')
    } catch {
      // Nothing was reached, so the token must not stay spent.
      release()
      sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/activate')
      return
    }
    const record = (result: AckResult, pageId: string | null = null): void => {
      deps.recordClick?.({
        clickId: outcome.clickId,
        entry: 'protocol',
        result,
        targetKind: claimed.target.kind,
        pageId,
        atMs: deps.now(),
      })
    }
    switch (outcome.kind) {
      case 'ignored':
        release()
        record('no-window')
        sendJson(res, 200, { plan: 'ignored' })
        return
      case 'delivered':
        record('navigated', outcome.pageId)
        sendJson(res, 200, {
          plan: outcome.focused ? 'focused' : 'delivered',
          delivered: true,
          pageId: outcome.pageId,
        })
        return
      case 'focused':
        record('navigated')
        sendJson(res, 200, { plan: 'focused', delivered: false })
        return
      case 'opened':
        record('navigated')
        sendJson(res, 200, { plan: 'opened' })
        return
      case 'failed':
        release()
        record(outcome.reason === 'not-ready' ? 'not-ready' : 'open-failed')
        if (outcome.reason === 'not-ready') {
          sendProblem(res, 'server-busy', '页面连接刚刚断开，请再点一次通知。', '/dnotify/activate')
        } else {
          sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/activate')
        }
    }
  }
}
