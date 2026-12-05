// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Validation of the one message shape the worker may post.
 *
 * The worker and the page share an origin but not a module realm; everything
 * arriving through `postMessage` is untrusted and must decode to a target this
 * version understands before any navigation runs.
 */

import { type ClickTarget, decodeTarget } from '../shared/target.ts'
import type { NavigateMessage } from './sw-types.ts'

/** A validated worker message plus its decoded target. */
export interface ParsedNavigateMessage {
  readonly message: NavigateMessage
  readonly target: ClickTarget
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Narrow one `message` event payload. */
export function parseNavigateMessage(value: unknown): ParsedNavigateMessage | null {
  if (!isRecord(value) || value.type !== 'ddn:navigate') return null
  if (typeof value.clickId !== 'string' || typeof value.deliveryId !== 'string') return null
  if (typeof value.target !== 'string') return null
  const target = decodeTarget(value.target)
  if (target === null) return null
  return {
    message: {
      type: 'ddn:navigate',
      clickId: value.clickId,
      deliveryId: value.deliveryId,
      target: value.target,
    },
    target,
  }
}
