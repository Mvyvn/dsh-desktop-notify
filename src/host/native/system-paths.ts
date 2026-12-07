// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Absolute paths of the Windows system executables this plugin starts.
 *
 * A bare `powershell.exe` is resolved through `PATH`, so a directory earlier in
 * `PATH` can shadow it. Both programs are system components and are addressed
 * by their documented location under `%SystemRoot%`; the bare name is only a
 * last resort for a process that has no system root at all.
 */

import { join } from 'node:path'

function systemRoot(): string | undefined {
  const root = process.env.SystemRoot ?? process.env.windir
  return root === undefined || root.trim() === '' ? undefined : root
}

/** `powershell.exe` under the system directory. */
export function windowsPowerShellPath(): string {
  const root = systemRoot()
  return root === undefined
    ? 'powershell.exe'
    : join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** `reg.exe` under the system directory. */
export function windowsRegPath(): string {
  const root = systemRoot()
  return root === undefined ? 'reg.exe' : join(root, 'System32', 'reg.exe')
}

/** `rundll32.exe` under the system directory; it is the Windows URL launcher. */
export function windowsRundll32Path(): string {
  const root = systemRoot()
  return root === undefined ? 'rundll32.exe' : join(root, 'System32', 'rundll32.exe')
}
