// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * `GET /dnotify/click`: the HTTP fallback for an OS notification click.
 *
 * The OS opens this URL in a browser tab, so the tab exists before this handler
 * runs and no script can close it. With an attached page the click is also
 * delivered as a navigate command — the existing tab switches without losing
 * its state — and this tab is then redirected to the authenticated deep link,
 * so it lands in DSH instead of parking on a dead end. Without an attached page
 * the same redirect is the only navigation.
 */

import type { ServerResponse } from 'node:http'
import { planActivation } from '../../domain/activation.ts'
import type { AckResult, Runtime } from '../../shared/contract.ts'
import { type ClickId, makeClickId } from '../../shared/ids.ts'
import type { WebRouteLike } from '../dsh.ts'
import type { EntryUrlCapture } from '../entry-url.ts'
import type { ClickRecord } from '../ledger.ts'
import type { PageRegistry } from '../page-registry.ts'
import type { RateLimiter } from '../rate-limit.ts'
import type { SseHub } from '../sse-channel.ts'
import type { TokenService } from '../token.ts'
import { readToken, rejectRateLimited, rejectToken, remoteKey } from './admission.ts'
import { sendEmpty, sendProblem } from './http.ts'

/** Dependencies of the click fallback. */
export interface ClickRouteDeps {
  readonly token: TokenService
  readonly registry: PageRegistry
  readonly hub: SseHub
  readonly entry: EntryUrlCapture
  readonly limiter: RateLimiter
  readonly runtime: () => Runtime
  readonly now: () => number
  readonly makeClickId?: () => ClickId
  /** Diagnostic sink for a click this entrance handled. */
  readonly recordClick?: (row: ClickRecord) => void
}

function redirect(res: ServerResponse, location: string): void {
  res.statusCode = 302
  res.setHeader('location', location)
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  res.end()
}

/** Build the click fallback handler. */
export function createClickHandler(deps: ClickRouteDeps): WebRouteLike['handler'] {
  const makeId = deps.makeClickId ?? (() => makeClickId())

  return (req, res) => {
    const raw = readToken(req)
    if (raw === null) {
      sendProblem(res, 'token-invalid', '缺少通知令牌。', '/dnotify/click')
      return
    }
    const verified = deps.token.verify(raw)
    if (!verified.ok) {
      rejectToken(res, verified, '/dnotify/click')
      return
    }
    const decision = deps.limiter.take(remoteKey(req), deps.now())
    if (!decision.allowed) {
      rejectRateLimited(res, decision, '/dnotify/click')
      return
    }
    // The token is single-use: reserve it before any side effect, and give the
    // reservation back only when this attempt reached nothing. A second click
    // of the same notification must not navigate twice.
    const claimed = deps.token.consume(raw)
    if (!claimed.ok) {
      rejectToken(res, claimed, '/dnotify/click')
      return
    }
    const jti = claimed.claims.jti
    const release = (): void => {
      deps.token.release(jti)
    }
    if (deps.runtime() === 'desktop') {
      release()
      sendProblem(
        res,
        'desktop-unsupported',
        '桌面端请使用通知自带的协议入口，HTTP 兜底不可鉴权。',
        '/dnotify/click',
      )
      return
    }

    const target = claimed.target
    const clickId = makeId()
    const record = (result: AckResult, pageId: string | null = null): void => {
      deps.recordClick?.({
        clickId,
        entry: 'http',
        result,
        targetKind: target.kind,
        pageId,
        atMs: deps.now(),
      })
    }
    const deepLink = (): string | null => {
      try {
        return deps.entry.deepLink(target)
      } catch {
        return null
      }
    }
    /** A navigate command reaches a page that already holds a session. */
    const pageLink = (): string | null => {
      try {
        return deps.entry.pageDeepLink(target)
      } catch {
        return null
      }
    }
    const plan = planActivation(target, deps.registry.deliveryPages())
    switch (plan.kind) {
      case 'ignore':
        release()
        sendEmpty(res, 204)
        return
      case 'open-url': {
        const link = target.kind === 'url' ? target.url : deepLink()
        if (link === null) {
          release()
          record('open-failed')
          sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/click')
          return
        }
        record('navigated')
        redirect(res, link)
        return
      }
      case 'open-deep-link': {
        const link = deepLink()
        if (link === null) {
          release()
          record('open-failed')
          sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/click')
          return
        }
        record('navigated')
        redirect(res, link)
        return
      }
      case 'deliver': {
        const link = deepLink()
        const navigationLink = pageLink()
        if (link === null || navigationLink === null) {
          release()
          record('open-failed')
          sendProblem(res, 'internal', '打开目标失败，详情见宿主日志。', '/dnotify/click')
          return
        }
        const delivered = deps.hub.sendNavigate(plan.pageId, {
          clickId,
          target,
          deepLink: navigationLink,
          atMs: deps.now(),
        })
        if (!delivered) {
          // The page vanished between the plan and the write. The tab this
          // click already opened can still reach the target, so the
          // reservation goes back and the redirect does the navigation.
          release()
          record('not-ready', plan.pageId)
        } else {
          record('navigated', plan.pageId)
        }
        redirect(res, link)
      }
    }
  }
}
