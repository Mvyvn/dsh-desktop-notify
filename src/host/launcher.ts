// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Open one URL with the platform launcher, without a shell.
 *
 * The command and arguments are fixed per platform; the URL is one argument,
 * never interpolated into a command string. A launcher that does not exit
 * within the deadline is killed and reported as a timeout, so a hung handler
 * cannot pin the plugin.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { windowsRundll32Path } from './native/system-paths.ts'

/** Result of one launch attempt. */
export type LaunchResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'invalid-url' | 'unsupported-platform' | 'spawn-failed' | 'timeout' | 'exit'
    }

/** The launcher port. */
export interface Launcher {
  open(url: string): Promise<LaunchResult>
}

/** Spawn shape used by tests. */
export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { readonly stdio: 'ignore'; readonly windowsHide: boolean },
) => ChildProcess

/** Options for the platform launcher. */
export interface LauncherOptions {
  readonly platform?: NodeJS.Platform
  readonly spawn?: SpawnLike
  readonly timeoutMs?: number
}

function commandFor(
  platform: NodeJS.Platform,
): { command: string; args: readonly string[] } | null {
  switch (platform) {
    case 'win32':
      // The system launcher is addressed absolutely so a `rundll32.exe` earlier
      // in `PATH` cannot be started instead.
      return { command: windowsRundll32Path(), args: ['url.dll,FileProtocolHandler'] }
    case 'linux':
      return { command: 'xdg-open', args: [] }
    case 'darwin':
      return { command: 'open', args: [] }
    default:
      return null
  }
}

/** Validate the schemes a click may open. */
export function isLaunchableUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol === 'dsh:') {
    return (
      url.hostname === 'open' &&
      (url.pathname === '' || url.pathname === '/') &&
      url.search === '' &&
      url.hash === '' &&
      url.username === '' &&
      url.password === ''
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  return url.hostname.length > 0 && url.username === '' && url.password === ''
}

/** Create the launcher for one platform. */
export function createLauncher(options: LauncherOptions = {}): Launcher {
  const platform = options.platform ?? process.platform
  const spawnImpl = options.spawn ?? spawn
  const timeoutMs = options.timeoutMs ?? 5_000
  const target = commandFor(platform)

  return {
    open(raw) {
      if (!isLaunchableUrl(raw)) return Promise.resolve({ ok: false, reason: 'invalid-url' })
      if (target === null) return Promise.resolve({ ok: false, reason: 'unsupported-platform' })
      let child: ChildProcess
      try {
        child = spawnImpl(target.command, [...target.args, raw], {
          stdio: 'ignore',
          windowsHide: true,
        })
      } catch {
        return Promise.resolve({ ok: false, reason: 'spawn-failed' })
      }
      return new Promise<LaunchResult>((resolve) => {
        let settled = false
        const finish = (result: LaunchResult): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(result)
        }
        const timer = setTimeout(() => {
          child.kill()
          finish({ ok: false, reason: 'timeout' })
        }, timeoutMs)
        child.once('error', () => {
          finish({ ok: false, reason: 'spawn-failed' })
        })
        child.once('exit', (code) => {
          finish(code === 0 ? { ok: true } : { ok: false, reason: 'exit' })
        })
      })
    },
  }
}
