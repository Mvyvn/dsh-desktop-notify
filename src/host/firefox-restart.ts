// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Best-effort Firefox restart after writing `user.js`.
 *
 * A preference change is only read at startup. Closing every visible Firefox
 * window with `WM_CLOSE` gives Firefox a chance to save its session; the helper
 * never force-kills a process. If a window refuses to close (a save prompt, a
 * modal), the caller gets a failure and must ask the user to restart manually.
 *
 * The close step runs in PowerShell because only Win32 exposes the window
 * state. The relaunch is a Node `spawn` with an argument array: a profile path
 * containing spaces must not be re-parsed as a command line.
 *
 * Windows is implemented because that is the platform where Firefox's
 * Notification Server preference matters. Other platforms report
 * `unsupported`; the preference is still written and the UI asks for a manual
 * restart.
 */

import { execFile, spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Marker that separates the helper's JSON result from any PowerShell noise. */
const OUTPUT_MARKER = 'DDN '

/** What the restart helper managed to do. */
export interface FirefoxRestartResult {
  readonly ok: boolean
  readonly reason?:
    | 'no-window'
    | 'no-exe'
    | 'close-failed'
    | 'still-running'
    | 'unsupported'
    | 'spawn-failed'
}

type ScriptStatus = 'closed' | 'no-window' | 'no-exe' | 'close-failed' | 'still-running'

interface ScriptResult {
  readonly status: ScriptStatus
  /** Absolute executable path; present only when `status` is `closed`. */
  readonly exe?: string
}

export const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class DdnFirefoxWindows
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
}
'@
$windows = New-Object System.Collections.Generic.List[object]
$callback = [DdnFirefoxWindows+EnumWindowsProc] {
  param($hWnd, $lParam)
  if ([DdnFirefoxWindows]::IsWindowVisible($hWnd)) {
    $name = New-Object System.Text.StringBuilder 256
    [void][DdnFirefoxWindows]::GetClassName($hWnd, $name, $name.Capacity)
    if ($name.ToString() -eq 'MozillaWindowClass') {
      [uint32]$owner = 0
      [void][DdnFirefoxWindows]::GetWindowThreadProcessId($hWnd, [ref]$owner)
      [void]$windows.Add([pscustomobject]@{ Handle = $hWnd; Owner = [int]$owner })
    }
  }
  return $true
}
[void][DdnFirefoxWindows]::EnumWindows($callback, [IntPtr]::Zero)
if ($windows.Count -eq 0) { Write-Output 'DDN {"status":"no-window"}'; exit 2 }
$exe = $null
foreach ($window in $windows) {
  try {
    $proc = Get-Process -Id $window.Owner -ErrorAction Stop
    if (-not [string]::IsNullOrWhiteSpace($proc.Path)) { $exe = $proc.Path; break }
  } catch {
    # A window owner that exits between enumeration and lookup is not fatal.
  }
}
if ([string]::IsNullOrWhiteSpace($exe)) { Write-Output 'DDN {"status":"no-exe"}'; exit 5 }
$posted = 0
foreach ($window in $windows) {
  if ([DdnFirefoxWindows]::PostMessage($window.Handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
    $posted += 1
  }
}
if ($posted -eq 0) { Write-Output 'DDN {"status":"close-failed"}'; exit 3 }
$owners = @($windows | ForEach-Object { $_.Owner } | Sort-Object -Unique)
$deadline = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
  $alive = @(Get-Process -Id $owners -ErrorAction SilentlyContinue)
  if ($alive.Count -eq 0) { break }
}
$alive = @(Get-Process -Id $owners -ErrorAction SilentlyContinue)
if ($alive.Count -gt 0) {
  Write-Output 'DDN {"status":"still-running"}'
  exit 4
}
$payload = @{ status = 'closed'; exe = $exe } | ConvertTo-Json -Compress
Write-Output ('DDN ' + $payload)
`

/** Parse the helper's final marker line; exported for tests. */
export function parseRestartOutput(stdout: string): ScriptResult | null {
  const lines = stdout.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (line === undefined || !line.startsWith(OUTPUT_MARKER)) continue
    try {
      const parsed: unknown = JSON.parse(line.slice(OUTPUT_MARKER.length))
      if (typeof parsed !== 'object' || parsed === null) continue
      const status = (parsed as { status?: unknown }).status
      if (status === 'no-window' || status === 'no-exe' || status === 'close-failed') {
        return { status }
      }
      if (status === 'still-running') return { status }
      if (status === 'closed') {
        const exe = (parsed as { exe?: unknown }).exe
        return typeof exe === 'string' && exe.length > 0 ? { status, exe } : { status: 'no-exe' }
      }
    } catch {
      // A malformed trailer is a failed restart, not a crash.
    }
  }
  return null
}

/** Arguments for the relaunch; no shell quoting is involved. */
export function firefoxLaunchArgs(profilePath: string, reopenUrl?: string): string[] {
  return ['-profile', profilePath, ...(reopenUrl === undefined ? [] : ['-new-tab', reopenUrl])]
}

async function closeAndGetExecutable(): Promise<ScriptResult> {
  try {
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT],
      { timeout: 25_000, windowsHide: true },
    )
    return parseRestartOutput(stdout) ?? { status: 'close-failed' }
  } catch (error) {
    // execFile rejects for a non-zero exit; the helper still printed the
    // reason on stdout, so parse it before falling back to spawn-failed.
    const stdout = (error as { stdout?: unknown }).stdout
    const parsed = typeof stdout === 'string' ? parseRestartOutput(stdout) : null
    return parsed ?? { status: 'close-failed' }
  }
}

async function launchFirefox(
  exe: string,
  profilePath: string,
  reopenUrl?: string,
): Promise<boolean> {
  if (!isAbsolute(exe)) return false
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, firefoxLaunchArgs(profilePath, reopenUrl), {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('spawn timeout'))
      }, 5_000)
      timer.unref?.()
      child.once('spawn', () => {
        clearTimeout(timer)
        child.unref()
        resolve()
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    return true
  } catch {
    return false
  }
}

/** Restart Firefox for `profilePath`, optionally reopening the DSH page. */
export async function restartFirefox(
  profilePath: string,
  reopenUrl?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<FirefoxRestartResult> {
  if (platform !== 'win32') return { ok: false, reason: 'unsupported' }
  const closed = await closeAndGetExecutable()
  if (closed.status !== 'closed' || closed.exe === undefined) {
    return { ok: false, reason: closed.status === 'closed' ? 'no-exe' : closed.status }
  }
  const launched = await launchFirefox(closed.exe, profilePath, reopenUrl)
  return launched ? { ok: true } : { ok: false, reason: 'spawn-failed' }
}
