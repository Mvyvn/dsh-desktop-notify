// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Runtime detection.
 *
 * The desktop shell serves pages from the `dsh-app:` scheme; the web shell is
 * http(s). User-agent sniffing is deliberately absent — a theme or a future
 * browser must not flip the notification lane.
 */

import type { Runtime } from '../shared/contract.ts'

/** Detect the shell serving this page. */
export function detectRuntime(locationLike: { readonly protocol: string }): Runtime {
  return locationLike.protocol === 'dsh-app:' ? 'desktop' : 'web'
}
