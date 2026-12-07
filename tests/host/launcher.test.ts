// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLauncher, isLaunchableUrl, type SpawnLike } from '../../src/host/launcher.ts'
import { windowsRundll32Path } from '../../src/host/native/system-paths.ts'

class FakeChild extends EventEmitter {
  readonly kill = vi.fn()
}

function spawnHarness(outcome: 'exit0' | 'exit1' | 'error' | 'hang') {
  const child = new FakeChild()
  const spawn = vi.fn<SpawnLike>(() => child as unknown as ChildProcess)
  queueMicrotask(() => {
    if (outcome === 'exit0') child.emit('exit', 0)
    else if (outcome === 'exit1') child.emit('exit', 1)
    else if (outcome === 'error') child.emit('error', new Error('missing'))
  })
  return { child, spawn }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('isLaunchableUrl', () => {
  it('accepts http, https, and the desktop open scheme', () => {
    expect(isLaunchableUrl('https://example.com/a')).toBe(true)
    expect(isLaunchableUrl('http://127.0.0.1:3080/')).toBe(true)
    expect(isLaunchableUrl('dsh://open')).toBe(true)
    expect(isLaunchableUrl('dsh://open/')).toBe(true)
  })

  it('rejects other schemes, credentials, and malformed values', () => {
    expect(isLaunchableUrl('javascript:alert(1)')).toBe(false)
    expect(isLaunchableUrl('file:///etc/passwd')).toBe(false)
    expect(isLaunchableUrl('dsh://sessions/1')).toBe(false)
    expect(isLaunchableUrl('dsh://open?target=1')).toBe(false)
    expect(isLaunchableUrl('https://user:pass@example.com/')).toBe(false)
    expect(isLaunchableUrl('not a url')).toBe(false)
  })
})

describe('createLauncher', () => {
  it('passes the URL as one argument without a shell', async () => {
    const { spawn } = spawnHarness('exit0')
    const launcher = createLauncher({ platform: 'win32', spawn })
    await expect(launcher.open('https://example.com/a')).resolves.toEqual({ ok: true })
    expect(spawn).toHaveBeenCalledWith(
      windowsRundll32Path(),
      ['url.dll,FileProtocolHandler', 'https://example.com/a'],
      { stdio: 'ignore', windowsHide: true },
    )
  })

  it('uses xdg-open on Linux', async () => {
    const { spawn } = spawnHarness('exit0')
    await createLauncher({ platform: 'linux', spawn }).open('dsh://open')
    expect(spawn).toHaveBeenCalledWith('xdg-open', ['dsh://open'], {
      stdio: 'ignore',
      windowsHide: true,
    })
  })

  it('reports a non-zero exit and a spawn error as failures', async () => {
    await expect(
      createLauncher({ platform: 'linux', spawn: spawnHarness('exit1').spawn }).open(
        'https://example.com/',
      ),
    ).resolves.toEqual({ ok: false, reason: 'exit' })
    await expect(
      createLauncher({ platform: 'linux', spawn: spawnHarness('error').spawn }).open(
        'https://example.com/',
      ),
    ).resolves.toEqual({ ok: false, reason: 'spawn-failed' })
  })

  it('kills a launcher that never exits', async () => {
    vi.useFakeTimers()
    const { child, spawn } = spawnHarness('hang')
    const pending = createLauncher({ platform: 'linux', spawn, timeoutMs: 100 }).open(
      'https://example.com/',
    )
    await vi.advanceTimersByTimeAsync(100)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' })
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('refuses an invalid URL and an unsupported platform before spawning', async () => {
    const spawn = vi.fn<SpawnLike>()
    await expect(
      createLauncher({ platform: 'linux', spawn }).open('javascript:x'),
    ).resolves.toEqual({
      ok: false,
      reason: 'invalid-url',
    })
    await expect(
      createLauncher({ platform: 'aix', spawn }).open('https://example.com/'),
    ).resolves.toEqual({
      ok: false,
      reason: 'unsupported-platform',
    })
    expect(spawn).not.toHaveBeenCalled()
  })
})
