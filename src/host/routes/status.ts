// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** `GET /dnotify/status`: one owner-only runtime snapshot. */

import type { StatusSnapshot } from '../../shared/contract.ts'
import type { PeerScope, WebRouteLike } from '../dsh.ts'
import { sendJson, sendProblem } from './http.ts'

/** Build the status handler. */
export function createStatusHandler(snapshot: () => StatusSnapshot): WebRouteLike['handler'] {
  return (_req, res, peer?: PeerScope) => {
    if (peer?.principal.kind !== 'owner') {
      sendProblem(res, 'forbidden', '仅本机所有者可读取运行状态。', '/dnotify/status')
      return
    }
    sendJson(res, 200, snapshot())
  }
}
