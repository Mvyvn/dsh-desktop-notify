// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** `POST /dnotify/firefox-pref`: read, change, and optionally restart Firefox. */

import type { FirefoxPrefAction } from '../../shared/contract.ts'
import type { PeerScope, WebRouteLike } from '../dsh.ts'
import type { FirefoxPrefManager } from '../firefox-pref.ts'
import { restartFirefox } from '../firefox-restart.ts'
import type { RateLimiter } from '../rate-limit.ts'
import { remoteKey } from './admission.ts'
import {
  isJsonContentType,
  isLoopbackRequest,
  parseJson,
  readBoundedBody,
  sendJson,
  sendProblem,
} from './http.ts'

const ACTIONS: readonly FirefoxPrefAction[] = ['status', 'set', 'revert']

/** Body ceiling: action, restart flag, and a bounded reopen URL. */
const BODY_MAX_BYTES = 4096

/** Dependencies of the Firefox-preference route. */
export interface FirefoxPrefRouteDeps {
  readonly manager: FirefoxPrefManager
  readonly origin: () => string
  /** Optional shared limiter; absent in unit tests that call the handler alone. */
  readonly limiter?: RateLimiter
  readonly now?: () => number
}

function actionOf(value: unknown): FirefoxPrefAction | null {
  if (typeof value !== 'object' || value === null) return null
  const action = (value as { action?: unknown }).action
  return typeof action === 'string' && (ACTIONS as readonly string[]).includes(action)
    ? (action as FirefoxPrefAction)
    : null
}

/**
 * Accept only a same-origin HTTP(S) page the host may reopen.
 *
 * The origin comes from the host webserver, never from a client-controlled
 * `Origin` header. The DSH entry token is stripped even though the page already
 * removes it before calling this route.
 */
function safeReopenUrl(value: unknown, origin: string): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null
  try {
    const base = new URL(origin).origin
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.origin !== base) return null
    if (url.username !== '' || url.password !== '') return null
    url.searchParams.delete('token')
    return url.href
  } catch {
    return null
  }
}

/** Build the Firefox-preference handler. */
export function createFirefoxPrefHandler(deps: FirefoxPrefRouteDeps): WebRouteLike['handler'] {
  let busy = false
  return async (req, res, peer?: PeerScope) => {
    if (peer?.principal.kind !== 'owner') {
      sendProblem(res, 'forbidden', '仅本机所有者可修改 Firefox 配置。', '/dnotify/firefox-pref')
      return
    }
    const decision = deps.limiter?.take(peer.id ?? remoteKey(req), deps.now?.() ?? Date.now())
    if (decision !== undefined && !decision.allowed) {
      res.setHeader('retry-after', String(decision.retryAfterSec))
      sendProblem(res, 'rate-limited', 'Firefox 配置请求过于频繁。', '/dnotify/firefox-pref')
      return
    }
    if (!isJsonContentType(req)) {
      sendProblem(res, 'body-invalid', '请求体必须是 application/json。', '/dnotify/firefox-pref')
      return
    }
    const body = await readBoundedBody(req, BODY_MAX_BYTES)
    if (!body.ok) {
      sendProblem(res, 'body-invalid', '请求体无法读取。', '/dnotify/firefox-pref')
      return
    }
    const json = parseJson(body.text)
    if (!json.ok) {
      sendProblem(res, 'body-invalid', '请求体不是合法 JSON。', '/dnotify/firefox-pref')
      return
    }
    const action = actionOf(json.value)
    if (action === null) {
      sendProblem(
        res,
        'body-invalid',
        'action 必须是 status、set 或 revert。',
        '/dnotify/firefox-pref',
      )
      return
    }

    const local = isLoopbackRequest(req)
    if (action === 'status') {
      sendJson(res, 200, deps.manager.status({ local }))
      return
    }

    if (busy) {
      sendProblem(res, 'server-busy', '已有 Firefox 配置操作正在进行。', '/dnotify/firefox-pref')
      return
    }
    busy = true
    try {
      const result = deps.manager.apply(action, { local })
      if (result.error !== undefined) {
        sendProblem(
          res,
          'internal',
          '无法安全读取或写入 Firefox user.js，未修改任何内容。',
          '/dnotify/firefox-pref',
        )
        return
      }
      const wantsRestart =
        typeof json.value === 'object' &&
        json.value !== null &&
        (json.value as { restart?: unknown }).restart === true
      if (!wantsRestart) {
        sendJson(res, 200, result.snapshot)
        return
      }
      if (result.profilePath === null) {
        sendJson(res, 200, {
          ...result.snapshot,
          restart: result.snapshot.reason === 'no-profile' ? 'no-profile' : 'failed',
        })
        return
      }
      const rawReopen =
        typeof json.value === 'object' && json.value !== null
          ? (json.value as { reopenUrl?: unknown }).reopenUrl
          : undefined
      let reopenUrl: string | null = null
      try {
        reopenUrl = safeReopenUrl(rawReopen, deps.origin())
      } catch {
        reopenUrl = null
      }
      const restarted = await restartFirefox(result.profilePath, reopenUrl ?? undefined)
      sendJson(res, 200, {
        ...result.snapshot,
        restart: restarted.ok
          ? 'ok'
          : restarted.reason === 'unsupported'
            ? 'unsupported'
            : 'failed',
      })
    } finally {
      busy = false
    }
  }
}
