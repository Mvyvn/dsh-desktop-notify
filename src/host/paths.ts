// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Package-relative paths.
 *
 * Source (`src/host/...`) and build output (`lib/host/...`) are both exactly
 * two directories below the package root, so one resolver serves tests and
 * the installed plugin without reading the environment.
 */

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The package root for a module URL living under `src/host` or `lib/host`. */
export function packageRootFrom(moduleUrl: string): string {
  return join(dirname(fileURLToPath(moduleUrl)), '..', '..')
}

/** Path of the built service worker. */
export function serviceWorkerPath(root: string): string {
  return join(root, 'lib', 'sw.js')
}

/** Path of the official-blue whale PNG used as the notification logo. */
export function notificationIconPath(root: string): string {
  return join(root, 'assets', 'deepseek-whale.png')
}
