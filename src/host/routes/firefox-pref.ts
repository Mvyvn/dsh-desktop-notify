// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** `POST /dnotify/firefox-pref`: read, change, and optionally restart Firefox. */

import type { FirefoxPrefAction } from '../../shared/contract.ts'
import type { PeerScope, WebRouteLike } from '../dsh.ts'
import type { FirefoxPrefManager } from '../firefox-pref.ts'
import { restartFirefox } from '../firefox-restart.ts'
import { isJsonContentType, parseJson, readBoundedBody, sendJson, sendProblem } from './http.ts'

const ACTIONS: readonly FirefoxPrefAction[] = ['status', 'set', 'revert']

function actionOf(value: unknown): FirefoxPrefAction | null {
  if (typeof value !== 'object' || value === null) return null
  const action = (value as { action?: unknown }).action
  return typeof action === 'string' && (ACTIONS as readonly string[]).includes(action)
    ? (action as FirefoxPrefAction)
    : null
}

/** Accept only a same-origin HTTP(S) page the host may reopen. */
function safeReopenUrl(value: unknown, origin: string): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null
  try {
    const base = new URL(origin).origin
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.origin !== base) return null
    return url.href
  } catch {
    return null
  }
}

/** Build the Firefox-preference handler. */
export function createFirefoxPrefHandler(
  manager: FirefoxPrefManager,
  origin: () => string,
): WebRouteLike['handler'] {
  return async (req, res, peer?: PeerScope) => {
    if (peer?.principal.kind !== 'owner') {
      sendProblem(res, 'forbidden', '仅本机所有者可修改 Firefox 配置。', '/dnotify/firefox-pref')
      return
    }
    if (!isJsonContentType(req)) {
      sendProblem(res, 'body-invalid', '请求体必须是 application/json。', '/dnotify/firefox-pref')
      return
    }
    const body = await readBoundedBody(req, 512)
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
    if (action === 'status') {
      sendJson(res, 200, manager.status())
      return
    }

    const result = manager.apply(action)
    if (result.error !== undefined) {
      sendProblem(
        res,
        'internal',
        '无法安全读取 Firefox user.js，未写入任何内容。',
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
      sendJson(res, 200, { ...result.snapshot, restart: 'unsupported' })
      return
    }
    const rawReopen =
      typeof json.value === 'object' && json.value !== null
        ? (json.value as { reopenUrl?: unknown }).reopenUrl
        : undefined
    const headerOrigin = req.headers.origin
    const requestOrigin =
      typeof headerOrigin === 'string' && headerOrigin.length > 0 ? headerOrigin : origin()
    const reopenUrl = safeReopenUrl(rawReopen, requestOrigin)
    const restarted = await restartFirefox(result.profilePath, reopenUrl ?? undefined)
    sendJson(res, 200, {
      ...result.snapshot,
      restart: restarted.ok ? 'ok' : restarted.reason === 'unsupported' ? 'unsupported' : 'failed',
    })
  }
}
