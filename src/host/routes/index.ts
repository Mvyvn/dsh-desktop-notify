// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Table-driven route registration.
 *
 * This file is the only place that calls `webServer.register`. Each row keeps
 * its own `auth`; the prefix fallback refuses everything the exact table did
 * not name, so an unknown `/dnotify/*` path never reaches a handler.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { ROUTES, type RouteId, type RouteSpec } from '../../shared/contract.ts'
import type { HostContext, LoggerLike, PeerScope, WebRouteLike } from '../dsh.ts'
import { hasClientHeader, isSameOrigin, sendMethodNotAllowed, sendProblem } from './http.ts'

/** The exact routes an implementation may supply. */
export type RouteHandlers = Partial<Record<Exclude<RouteId, 'fallback'>, WebRouteLike['handler']>>

/** Dependencies of the route table. */
export interface RegisterRoutesDeps {
  readonly handlers: RouteHandlers
  readonly logger: LoggerLike
  /** Current public webserver origin, when it can be read. */
  readonly origin?: () => string
}

function methodOf(spec: RouteSpec): string | null {
  return spec.method === 'ANY' ? null : spec.method
}

/** Wrap one handler with method, origin, and client-header admission. */
function guard(
  spec: RouteSpec,
  handler: WebRouteLike['handler'],
  logger: LoggerLike,
  origin: (() => string) | undefined,
): WebRouteLike['handler'] {
  const method = methodOf(spec)
  return async (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => {
    if (method !== null && req.method !== method) {
      sendMethodNotAllowed(res, method)
      return
    }
    if (spec.auth === 'required') {
      let allowedOrigin: string | undefined
      try {
        allowedOrigin = origin?.()
      } catch {
        allowedOrigin = undefined
      }
      if (!isSameOrigin(req, allowedOrigin)) {
        sendProblem(res, 'origin-mismatch', '请求来源与当前实例不一致。', spec.path)
        return
      }
    }
    if (spec.clientHeader && !hasClientHeader(req)) {
      sendProblem(res, 'client-header-required', '数据路由要求 X-DDN-Client: 1。', spec.path)
      return
    }
    try {
      await handler(req, res, peer)
    } catch (error) {
      logger.error(
        { route: spec.id, error: error instanceof Error ? error.name : 'unknown' },
        'route.failed',
      )
      if (res.headersSent) {
        res.destroy()
        return
      }
      sendProblem(res, 'internal', '内部错误，详情见宿主日志。', spec.path)
    }
  }
}

/**
 * Register every implemented route and the deny fallback.
 *
 * Registration is transactional: if one row throws, the rows already added are
 * removed before the error propagates, so a failed load leaves no half table.
 */
export function registerRoutes(ctx: HostContext, deps: RegisterRoutesDeps): void {
  ctx.effect(() => {
    const disposers: (() => void)[] = []
    try {
      for (const spec of ROUTES) {
        if (spec.kind === 'prefix') continue
        const handler = deps.handlers[spec.id]
        if (handler === undefined) continue
        disposers.push(
          ctx.webServer.register({
            kind: spec.kind,
            path: spec.path,
            auth: spec.auth,
            handler: guard(spec, handler, deps.logger, deps.origin),
          }),
        )
      }

      const fallback = ROUTES.find((route) => route.id === 'fallback')
      if (fallback === undefined) throw new Error('route table has no fallback row')
      disposers.push(
        ctx.webServer.register({
          kind: 'prefix',
          path: fallback.path,
          auth: 'deny',
          handler: (_req, res) => {
            sendProblem(res, 'forbidden', '未知的 /dnotify 路径。', fallback.path)
          },
        }),
      )
    } catch (error) {
      for (const dispose of disposers) dispose()
      throw error
    }
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'dsh-desktop-notify: routes')
}
