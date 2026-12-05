// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Best-effort Firefox restart after writing `user.js`.
 *
 * A preference change is only read at startup. Closing the browser with
 * `CloseMainWindow()` gives Firefox a chance to save its session; the helper
 * never force-kills a process. If a window refuses to close (a save prompt, a
 * modal), the caller gets a failure and must ask the user to restart manually.
 *
 * Windows is implemented because that is the platform where Firefox's
 * Notification Server preference matters. Other platforms report
 * `unsupported`; the preference is still written and the UI asks for a manual
 * restart.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** What the restart helper managed to do. */
export interface FirefoxRestartResult {
  readonly ok: boolean
  readonly reason?: 'no-window' | 'close-failed' | 'still-running' | 'unsupported' | 'spawn-failed'
}

const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$p = Get-Process firefox -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1
if ($null -eq $p) { Write-Output 'no-window'; exit 2 }
$exe = $p.Path
if (-not $p.CloseMainWindow()) { Write-Output 'close-failed'; exit 3 }
$deadline = (Get-Date).AddSeconds(8)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
  if (-not (Get-Process firefox -ErrorAction SilentlyContinue)) { break }
}
if (Get-Process firefox -ErrorAction SilentlyContinue) { Write-Output 'still-running'; exit 4 }
$launch = @('-profile', $env:DDN_FIREFOX_PROFILE)
if ($env:DDN_FIREFOX_REOPEN) { $launch += @('-new-tab', $env:DDN_FIREFOX_REOPEN) }
Start-Process -FilePath $exe -ArgumentList $launch
Write-Output 'ok'
`

/** Restart Firefox for `profilePath`, optionally reopening the DSH page. */
export async function restartFirefox(
  profilePath: string,
  reopenUrl?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<FirefoxRestartResult> {
  if (platform !== 'win32') return { ok: false, reason: 'unsupported' }
  try {
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT],
      {
        timeout: 20_000,
        windowsHide: true,
        env: {
          ...process.env,
          DDN_FIREFOX_PROFILE: profilePath,
          ...(reopenUrl === undefined ? {} : { DDN_FIREFOX_REOPEN: reopenUrl }),
        },
      },
    )
    const result = stdout.trim().split(/\r?\n/).at(-1)
    if (result === 'ok') return { ok: true }
    if (result === 'no-window') return { ok: false, reason: 'no-window' }
    if (result === 'close-failed') return { ok: false, reason: 'close-failed' }
    if (result === 'still-running') return { ok: false, reason: 'still-running' }
    return { ok: false, reason: 'spawn-failed' }
  } catch {
    return { ok: false, reason: 'spawn-failed' }
  }
}
