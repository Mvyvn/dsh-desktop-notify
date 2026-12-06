// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The one Firefox preference this plugin can manage: turn off the Windows
 * Notification Server backend so a notification click reaches the page.
 *
 * Firefox content pages cannot write `about:config`. The host therefore edits
 * the default profile's `user.js`, which Firefox applies at startup; the page
 * only asks for a status or a set/revert action. The file is never parsed as
 * anything but text, only the managed block is touched, and a client-provided
 * path is never accepted.
 */

import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { FirefoxPrefSnapshot } from '../shared/contract.ts'

/** Firefox's Windows notification-server preference. */
export const FIREFOX_NOTIFICATION_PREF =
  'alerts.useSystemBackend.windows.notificationserver.enabled'

const BLOCK_START = '// >>> dsh-desktop-notify firefox pref >>>'
const BLOCK_END = '// <<< dsh-desktop-notify firefox pref <<<'
const MAX_USER_JS_BYTES = 1024 * 1024
const MAX_PREFS_JS_BYTES = 8 * 1024 * 1024

/** The host-side manager the route uses. */
export interface FirefoxPrefManager {
  status(): FirefoxPrefSnapshot
  apply(action: 'set' | 'revert'): FirefoxApplyResult
}

/** One applied write plus the profile path the route may restart. */
export interface FirefoxApplyResult {
  readonly snapshot: FirefoxPrefSnapshot
  readonly profilePath: string | null
  /** Set when the existing user.js could not be read safely and was left alone. */
  readonly error?: 'user-js-too-large' | 'user-js-unreadable'
}

/** Construction seam for tests and non-default homes. */
export interface FirefoxPrefOptions {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  /** Explicit Firefox root, used by tests; production resolves it by platform. */
  readonly root?: string
}

interface Profile {
  readonly name: string
  readonly path: string
  readonly default: boolean
  readonly installDefault: boolean
  readonly prefsMtime: number
}

interface IniSection {
  readonly name: string
  readonly values: Readonly<Record<string, string>>
}

function rootFor(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string | null {
  if (platform === 'win32') {
    const appData = env.APPDATA
    return join(
      appData === undefined || appData.length === 0 ? join(home, 'AppData', 'Roaming') : appData,
      'Mozilla',
      'Firefox',
    )
  }
  if (platform === 'linux') return join(home, '.mozilla', 'firefox')
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Firefox')
  return null
}

function parseIni(text: string): IniSection[] {
  const sections: { name: string; values: Record<string, string> }[] = []
  let current: { name: string; values: Record<string, string> } | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      current = { name: line.slice(1, -1), values: {} }
      sections.push(current)
      continue
    }
    if (current === null) continue
    const separator = line.indexOf('=')
    if (separator < 0) continue
    current.values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim()
  }
  return sections
}

function insideRoot(root: string, path: string): boolean {
  const absolute = resolve(path)
  const base = resolve(root)
  return absolute === base || absolute.startsWith(`${base}${sep}`)
}

function profilesOf(root: string): Profile[] {
  const profilesIni = join(root, 'profiles.ini')
  if (!existsSync(profilesIni)) return []
  let sections: IniSection[]
  try {
    sections = parseIni(readFileSync(profilesIni, 'utf8'))
  } catch {
    return []
  }
  let installDefault: string | null = null
  try {
    const installs = parseIni(readFileSync(join(root, 'installs.ini'), 'utf8'))
    for (const section of installs) {
      const value = section.values.Default
      if (value !== undefined && value.length > 0) installDefault = value
    }
  } catch {
    // installs.ini is optional.
  }

  const profiles: Profile[] = []
  for (const section of sections) {
    if (!section.name.startsWith('Profile')) continue
    const rawPath = section.values.Path
    if (rawPath === undefined || rawPath.length === 0) continue
    const path = resolve(root, rawPath)
    if (!insideRoot(root, path)) continue
    if (!existsSync(join(path, 'prefs.js'))) continue
    let prefsMtime = 0
    try {
      prefsMtime = statSync(join(path, 'prefs.js')).mtimeMs
    } catch {
      // A profile whose prefs cannot be read is still a candidate.
    }
    const name = section.values.Name ?? basename(path)
    profiles.push({
      name,
      path,
      default: section.values.Default === '1',
      installDefault:
        installDefault !== null &&
        insideRoot(root, resolve(root, installDefault)) &&
        resolve(path) === resolve(root, installDefault),
      prefsMtime,
    })
  }
  return profiles.sort((left, right) => {
    if (left.installDefault !== right.installDefault) return left.installDefault ? -1 : 1
    if (left.default !== right.default) return left.default ? -1 : 1
    return right.prefsMtime - left.prefsMtime
  })
}

function readSmall(path: string, maxBytes: number): string | null {
  try {
    if (statSync(path).size > maxBytes) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function prefPattern(): RegExp {
  return new RegExp(
    `^user_pref\\("${FIREFOX_NOTIFICATION_PREF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}",\\s*(true|false)\\);`,
    'gm',
  )
}

function readPref(text: string | null): boolean | null {
  if (text === null) return null
  const pattern = prefPattern()
  let value: boolean | null = null
  for (const match of text.matchAll(pattern)) {
    value = match[1] === 'true'
  }
  return value
}

function blockPattern(): RegExp {
  return new RegExp(
    `\\n?${BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`,
    'm',
  )
}

function managedValue(text: string): boolean | null {
  const match = blockPattern().exec(text)
  if (match === null) return null
  return readPref(match[0])
}

type UserJsRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: 'user-js-too-large' | 'user-js-unreadable' }

function readUserJs(path: string): UserJsRead {
  try {
    if (statSync(path).size > MAX_USER_JS_BYTES) {
      return { ok: false, error: 'user-js-too-large' }
    }
    return { ok: true, text: readFileSync(path, 'utf8') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, text: '' }
    return { ok: false, error: 'user-js-unreadable' }
  }
}

function writeBlock(
  path: string,
  value: boolean,
): 'user-js-too-large' | 'user-js-unreadable' | null {
  const current = readUserJs(path)
  if (!current.ok) return current.error
  const block = `${BLOCK_START}\nuser_pref("${FIREFOX_NOTIFICATION_PREF}", ${value ? 'true' : 'false'});\n${BLOCK_END}`
  const pattern = blockPattern()
  const next = pattern.test(current.text)
    ? current.text.replace(pattern, `\n${block}\n`)
    : `${current.text.replace(/\s*$/, '')}\n\n${block}\n`
  const temporary = `${path}.ddn-${String(process.pid)}.tmp`
  writeFileSync(temporary, next, 'utf8')
  renameSync(temporary, path)
  return null
}

function snapshotOf(profile: Profile | undefined): FirefoxPrefSnapshot {
  if (profile === undefined) {
    return { available: false, profile: null, configured: false, managed: false, value: null }
  }
  const user = readSmall(join(profile.path, 'user.js'), MAX_USER_JS_BYTES)
  const prefs = readSmall(join(profile.path, 'prefs.js'), MAX_PREFS_JS_BYTES)
  const ours = user === null ? null : managedValue(user)
  const value = ours ?? readPref(user) ?? readPref(prefs)
  return {
    available: true,
    profile: profile.name,
    configured: value === false,
    managed: ours !== null,
    value,
  }
}

/** Build the Firefox preference manager. */
export function createFirefoxPrefManager(options: FirefoxPrefOptions = {}): FirefoxPrefManager {
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const root = options.root ?? rootFor(platform, home, env)
  const profiles = (): Profile[] => (root === null ? [] : profilesOf(root))

  return {
    status() {
      return snapshotOf(profiles()[0])
    },
    apply(action) {
      const profile = profiles()[0]
      if (profile === undefined) {
        return { snapshot: snapshotOf(undefined), profilePath: null }
      }
      const error = writeBlock(join(profile.path, 'user.js'), action !== 'set')
      return {
        snapshot: snapshotOf(profile),
        profilePath: profile.path,
        ...(error === null ? {} : { error }),
      }
    },
  }
}
