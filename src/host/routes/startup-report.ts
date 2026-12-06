// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** `POST /dnotify/startup-report`: the page's dsh-market upgrade count. */

import type { PeerScope, WebRouteLike } from '../dsh.ts'
import type { StartupReporter } from '../startup.ts'
import { isJsonContentType, parseJson, readBoundedBody, sendJson, sendProblem } from './http.ts'

/** Build the startup-report handler. */
export function createStartupReportHandler(reporter: StartupReporter): WebRouteLike['handler'] {
  return async (req, res, peer?: PeerScope) => {
    if (peer?.principal.kind !== 'owner') {
      sendProblem(res, 'forbidden', '仅本机所有者可上报启动简报。', '/dnotify/startup-report')
      return
    }
    if (!isJsonContentType(req)) {
      sendProblem(res, 'body-invalid', '请求体必须是 application/json。', '/dnotify/startup-report')
      return
    }
    const body = await readBoundedBody(req, 512)
    if (!body.ok) {
      sendProblem(res, 'body-invalid', '请求体无法读取。', '/dnotify/startup-report')
      return
    }
    const json = parseJson(body.text)
    if (!json.ok || typeof json.value !== 'object' || json.value === null) {
      sendProblem(res, 'body-invalid', '请求体不是合法 JSON 对象。', '/dnotify/startup-report')
      return
    }
    const value = (json.value as { updatable?: unknown }).updatable
    reporter.reportUpdatable(value)
    sendJson(res, 200, { ok: true })
  }
}
