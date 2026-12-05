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

import type { Runtime } from '../../shared/contract.ts'
import type { Activator } from '../activator.ts'
import type { WebRouteLike } from '../dsh.ts'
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

    const outcome = await deps.activator.activate(verified.target, 'protocol')
    switch (outcome.kind) {
      case 'ignored':
        sendJson(res, 200, { plan: 'ignored' })
        return
      case 'delivered':
        sendJson(res, 200, {
          plan: outcome.focused ? 'focused' : 'delivered',
          delivered: true,
          pageId: outcome.pageId,
        })
        return
      case 'focused':
        sendJson(res, 200, { plan: 'focused', delivered: false })
        return
      case 'opened':
        sendJson(res, 200, { plan: 'opened' })
        return
      case 'failed':
        if (outcome.reason === 'not-ready') {
          sendProblem(res, 'server-busy', '页面连接刚刚断开，请再点一次通知。', '/dnotify/activate')
        } else {
          sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/activate')
        }
    }
  }
}
