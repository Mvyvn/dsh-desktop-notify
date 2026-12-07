// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Deep-link navigation with at most one parked waiter.
 *
 * Plugin load order is not guaranteed, so a click can arrive before the
 * `uiWorkspace` service exists. The retry is driven by the service-registration
 * event, not a poll.
 *
 * A listener per click would accumulate for the whole page lifetime if the
 * service never appeared. Instead the newest target replaces the parked one,
 * the wait expires, and disposal removes both listener and timer.
 */

import type { ClickTarget } from '../shared/target.ts'
import type { ClientContext } from './dsh-ctx.ts'
import { type NavigateOutcome, openTarget } from './navigate.ts'

/** How long a click waits for `uiWorkspace` before reporting `not-ready`. */
export const NAVIGATE_WAIT_MS = 15_000

/** One navigation executor bound to a page's client context. */
export interface NavigationQueue {
  /** Execute now, or park this target until the workspace service appears. */
  dispatch(target: ClickTarget, onOutcome?: (outcome: NavigateOutcome) => void): void
  /** Settle a parked target as `not-ready` and remove its listener. */
  dispose(): void
}

interface Waiter {
  settle(outcome: NavigateOutcome): void
}

/** Build the queue for one page. */
export function createNavigationQueue(
  ctx: ClientContext,
  waitMs: number = NAVIGATE_WAIT_MS,
): NavigationQueue {
  let parked: Waiter | undefined
  let closed = false

  const dispatch: NavigationQueue['dispatch'] = (target, onOutcome) => {
    if (closed) {
      onOutcome?.({ ok: false, reason: 'not-ready' })
      return
    }
    // A new click supersedes anything parked, whether or not it runs now: an
    // immediate success must not leave an older target to fire later.
    parked?.settle({ ok: false, reason: 'not-ready' })
    const immediate = openTarget(ctx, target)
    if (immediate.ok || immediate.reason !== 'not-ready') {
      onOutcome?.(immediate)
      return
    }
    let done = false
    let off: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (outcome: NavigateOutcome): void => {
      if (done) return
      done = true
      off?.()
      off = undefined
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (parked?.settle === settle) parked = undefined
      onOutcome?.(outcome)
    }
    off = ctx.on('internal/service', (name) => {
      if (name !== 'uiWorkspace') return
      settle(openTarget(ctx, target))
    })
    timer = setTimeout(() => {
      settle({ ok: false, reason: 'not-ready' })
    }, waitMs)
    parked = { settle }
  }

  return {
    dispatch,
    dispose: () => {
      closed = true
      parked?.settle({ ok: false, reason: 'not-ready' })
    },
  }
}
