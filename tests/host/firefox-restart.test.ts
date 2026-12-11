// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import {
  firefoxLaunchArgs,
  parseRestartOutput,
  restartFirefox,
  WINDOWS_SCRIPT,
  windowsScript,
} from '../../src/host/firefox-restart.ts'

describe('restartFirefox', () => {
  it('reports unsupported platforms without spawning a process', async () => {
    await expect(restartFirefox('/tmp/profile', undefined, 'linux')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
    })
    await expect(restartFirefox('/tmp/profile', undefined, 'darwin')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })

  it('parses the helper trailer even when PowerShell exits non-zero', () => {
    expect(parseRestartOutput('noise\nDDN {"status":"no-window"}\n')).toEqual({
      status: 'no-window',
    })
    expect(parseRestartOutput('DDN {"status":"still-running"}')).toEqual({
      status: 'still-running',
    })
    expect(
      parseRestartOutput('DDN {"status":"closed","exe":"C:\\\\Firefox\\\\firefox.exe"}'),
    ).toEqual({
      status: 'closed',
      exe: 'C:\\Firefox\\firefox.exe',
    })
    expect(parseRestartOutput('DDN {"status":"closed"}')).toEqual({ status: 'no-exe' })
    expect(parseRestartOutput('garbage')).toBeNull()
  })

  it('enumerates every Firefox window instead of one main window', () => {
    expect(WINDOWS_SCRIPT).toContain('EnumWindows')
    expect(WINDOWS_SCRIPT).toContain('MozillaWindowClass')
    expect(WINDOWS_SCRIPT).toContain('PostMessage')
    expect(WINDOWS_SCRIPT).not.toContain('Select-Object -First 1')
    expect(WINDOWS_SCRIPT).not.toContain('CloseMainWindow')
  })

  it('verifies the window owner is firefox.exe before closing or relaunching', () => {
    // The class name alone is not an identity: any local process can use it.
    expect(WINDOWS_SCRIPT).toContain("$proc.ProcessName -ne 'firefox'")
    expect(WINDOWS_SCRIPT).toContain("GetFileName($path) -ne 'firefox.exe'")
    expect(WINDOWS_SCRIPT).toContain('IsPathRooted($path)')
    expect(WINDOWS_SCRIPT).toContain('Test-Path -LiteralPath $path -PathType Leaf')
    expect(WINDOWS_SCRIPT).toContain('foreach ($window in $verified)')
  })

  it('leaves windows opened with another profile alone', () => {
    expect(WINDOWS_SCRIPT).toContain('-profile')
    expect(WINDOWS_SCRIPT).toContain("$targetProfile.TrimEnd([char]92)")
    const script = windowsScript("C:\\Users\\O'Brien\\Profiles\\p1")
    expect(script).toContain("C:\\Users\\O''Brien\\Profiles\\p1")
    expect(script).not.toContain('__DDN_PROFILE__')
    // The helper is a JavaScript template, so the PowerShell regex must still
    // receive a real `\s` escape rather than the letter `s`.
    expect(script).toContain('\\s)-profile\\s+')
  })

  it('passes profile and reopen URL as separate argv entries', () => {
    expect(firefoxLaunchArgs('C:\\Users\\A B\\profile', 'https://example.test/?a=1')).toEqual([
      '-profile',
      'C:\\Users\\A B\\profile',
      '-new-tab',
      'https://example.test/?a=1',
    ])
    expect(firefoxLaunchArgs('/tmp/profile')).toEqual(['-profile', '/tmp/profile'])
  })
})
