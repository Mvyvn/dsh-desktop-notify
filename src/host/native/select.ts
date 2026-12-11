// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Native backend selection by platform.
 *
 * One backend per process: the composition root owns its lifetime, and a
 * platform without an implementation selects `null` instead of failing the
 * plugin. Windows activation returns through the registered protocol route;
 * Linux activation returns through the D-Bus signal callback installed here.
 */

import type { NotificationBackend } from './backend.ts'
import { createLinuxDbusBackend } from './linux-notify.ts'
import { createWin32ToastBackend, windowsActivationPortFile } from './win32-toast.ts'

/** Inputs the selection needs from the composition root. */
export interface SelectBackendOptions {
  readonly platform?: NodeJS.Platform
  /** Linux only: receives the opaque activation URL of an accepted click. */
  readonly onActivate?: ((activationUrl: string) => void) | undefined
  /** Linux only: receives a fixed failure code from the backend. */
  readonly onError?: ((reason: string) => void) | undefined
}

/** Pick the backend for the current platform, or `null` when unsupported. */
export function selectBackend(options: SelectBackendOptions = {}): NotificationBackend | null {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') {
    const portFile = windowsActivationPortFile()
    return createWin32ToastBackend({
      platform,
      ...(portFile === null ? {} : { portFile }),
    })
  }
  if (platform === 'linux') {
    return createLinuxDbusBackend({
      ...(options.onActivate === undefined ? {} : { onActivate: options.onActivate }),
      ...(options.onError === undefined ? {} : { onError: options.onError }),
    })
  }
  return null
}
