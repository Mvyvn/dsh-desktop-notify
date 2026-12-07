// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * `GET /dnotify/events`: the page's SSE stream.
 *
 * The handler admits the page into the registry, then hands the response to
 * the hub. Closing the socket detaches the stream; replacing it with a second
 * connection is the hub's job.
 */

import type { WebRouteLike } from '../dsh.ts'
import { type PageRegistry, parsePageId } from '../page-registry.ts'
import type { SseHub } from '../sse-channel.ts'
import { requestUrl, sendProblem } from './http.ts'

const SEQ_PATTERN = /^(0|[1-9][0-9]{0,15})$/

/** Options of the events route. */
interface EventsRouteOptions {
  /** Called after a page's stream is attached, so the host can stop waiting. */
  readonly onAttached?: () => void
}

/** Build the SSE handler. */
export function createEventsHandler(
  registry: PageRegistry,
  hub: SseHub,
  options: EventsRouteOptions = {},
): WebRouteLike['handler'] {
  return (req, res) => {
    const url = requestUrl(req)
    const pageId = parsePageId(url.searchParams.get('pageId') ?? '')
    if (pageId === null) {
      sendProblem(res, 'body-invalid', 'pageId 缺失或格式不正确。', '/dnotify/events')
      return
    }
    const seq = url.searchParams.get('seq')
    if (seq !== null && !SEQ_PATTERN.test(seq)) {
      sendProblem(res, 'body-invalid', 'seq 必须是非负整数。', '/dnotify/events')
      return
    }
    if (!registry.attach(pageId)) {
      sendProblem(res, 'server-busy', '页面数量已达上限，请关闭闲置标签后重试。', '/dnotify/events')
      return
    }
    hub.open(pageId, res, () => {
      registry.detach(pageId)
    })
    options.onAttached?.()
  }
}
