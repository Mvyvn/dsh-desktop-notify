// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The Linux D-Bus activation callback, turned into an activation.
 *
 * The backend hands over the same loopback URL that Windows carries in a
 * toast, so both platforms share one admission shape: parse `?t=`, verify the
 * capability token, then run the same activator the HTTP routes use.
 */

import type { Activator } from './activator.ts'
import type { LoggerLike } from './dsh.ts'
import type { TokenService } from './token.ts'

/** Dependencies of the native activation callback. */
export interface NativeActivationDeps {
  readonly token: TokenService
  readonly activator: Activator
  readonly log: LoggerLike
}

/** Build the callback the Linux backend invokes on `ActionInvoked`. */
export function createNativeActivation(deps: NativeActivationDeps): (url: string) => Promise<void> {
  return async (raw) => {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      deps.log.warn({ reason: 'url-invalid' }, 'click.native-rejected')
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      deps.log.warn({ reason: 'scheme-invalid' }, 'click.native-rejected')
      return
    }
    const token = url.searchParams.get('t')
    if (token === null || token.length === 0) {
      deps.log.warn({ reason: 'token-missing' }, 'click.native-rejected')
      return
    }
    const verified = deps.token.consume(token)
    if (!verified.ok) {
      deps.log.warn({ reason: verified.reason }, 'click.native-rejected')
      return
    }
    let outcome: Awaited<ReturnType<Activator['activate']>>
    try {
      outcome = await deps.activator.activate(verified.target, 'protocol')
    } catch {
      // Nothing was reached, so the token must not stay spent.
      deps.token.release(verified.claims.jti)
      deps.log.warn({ reason: 'activation-failed' }, 'click.native-rejected')
      return
    }
    // A click that reached no window may be tried again; a click that did
    // something is spent, so a replayed URL cannot act twice.
    if (outcome.kind === 'ignored' || outcome.kind === 'failed') {
      deps.token.release(verified.claims.jti)
    }
    deps.log.info(
      {
        kind: outcome.kind,
        ...(outcome.kind === 'failed' ? { reason: outcome.reason } : {}),
      },
      'click.native',
    )
  }
}
