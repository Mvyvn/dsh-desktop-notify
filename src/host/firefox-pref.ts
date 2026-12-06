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
 *
 * The preference only exists on Windows. The manager also refuses a remote
 * request: writing the host's profile cannot affect the Firefox instance that
 * displays a page on another machine.
 */

import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { FirefoxPrefReason, FirefoxPrefSnapshot } from '../shared/contract.ts'

/** Firefox's Windows notification-server preference. */
export const FIREFOX_NOTIFICATION_PREF =
  'alerts.useSystemBackend.windows.notificationserver.enabled'

const BLOCK_START = '// >>> dsh-desktop-notify firefox pref >>>'
const BLOCK_END = '// <<< dsh-desktop-notify firefox pref <<<'
const MAX_USER_JS_BYTES = 1024 * 1024
const MAX_PREFS_JS_BYTES = 8 * 1024 * 1024

/** A safe write failure the route can report without exposing file contents. */
export type FirefoxPrefError =
  | 'user-js-too-large'
  | 'user-js-unreadable'
  | 'user-js-symlink'
  | 'user-js-write-failed'

/** The host-side manager the route uses. */
export interface FirefoxPrefManager {
  status(options?: FirefoxPrefStatusOptions): FirefoxPrefSnapshot
  apply(action: 'set' | 'revert', options?: FirefoxPrefStatusOptions): FirefoxApplyResult
}

/** Whether the current request originates on the DSH host itself. */
export interface FirefoxPrefStatusOptions {
  readonly local?: boolean
}

/** One applied write plus the profile path the route may restart. */
export interface FirefoxApplyResult {
  readonly snapshot: FirefoxPrefSnapshot
  readonly profilePath: string | null
  /** Set when the existing user.js could not be read or replaced safely. */
  readonly error?: FirefoxPrefError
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

function rootFor(home: string, env: NodeJS.ProcessEnv): string {
  const appData = env.APPDATA
  const base =
    appData === undefined || appData.trim().length === 0
      ? join(home, 'AppData', 'Roaming')
      : appData
  return join(base, 'Mozilla', 'Firefox')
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

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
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
  let installDefaults: Set<string>
  try {
    const installs = parseIni(readFileSync(join(root, 'installs.ini'), 'utf8'))
    installDefaults = new Set(
      installs
        .map((section) => section.values.Default)
        .filter((value): value is string => value !== undefined && value.length > 0)
        .map((value) => resolve(root, value))
        .filter((value) => insideRoot(root, value)),
    )
  } catch {
    // installs.ini is optional; older Firefox versions only have profiles.ini.
    installDefaults = new Set()
  }

  const profiles: Profile[] = []
  for (const section of sections) {
    if (!section.name.startsWith('Profile')) continue
    const rawPath = section.values.Path
    if (rawPath === undefined || rawPath.length === 0) continue
    const path = resolve(root, rawPath)
    if (!insideRoot(root, path)) continue
    // A profile created by a recent Firefox may not have prefs.js until its
    // first run. The directory is the required fact; prefs.js is optional.
    if (!isDirectory(path)) continue
    let prefsMtime = 0
    try {
      prefsMtime = statSync(join(path, 'prefs.js')).mtimeMs
    } catch {
      // A profile without prefs.js is still a valid write target.
    }
    const name = section.values.Name ?? basename(path)
    const resolved = resolve(path)
    profiles.push({
      name,
      path,
      default: section.values.Default === '1',
      installDefault: installDefaults.has(resolved),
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

/**
 * Effective preference value in `user.js`.
 *
 * Firefox applies `user_pref` lines in file order, so a preference set after
 * our managed block wins. `managed` reports whether the block exists, not
 * whether its value is effective.
 */
function effectiveUserPref(text: string): { value: boolean | null; managed: boolean } {
  const block = blockPattern().exec(text)
  let lastValue: boolean | null = null
  let lastIndex = -1
  for (const match of text.matchAll(prefPattern())) {
    lastValue = match[1] === 'true'
    lastIndex = match.index ?? -1
  }
  if (block === null) return { value: lastValue, managed: false }
  const blockEnd = (block.index ?? 0) + block[0].length
  if (lastIndex > blockEnd) return { value: lastValue, managed: true }
  return { value: readPref(block[0]), managed: true }
}

type UserJsRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: FirefoxPrefError }

function readUserJs(path: string): UserJsRead {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return { ok: false, error: 'user-js-symlink' }
    if (!stat.isFile()) return { ok: false, error: 'user-js-unreadable' }
    if (stat.size > MAX_USER_JS_BYTES) return { ok: false, error: 'user-js-too-large' }
    return { ok: true, text: readFileSync(path, 'utf8') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, text: '' }
    return { ok: false, error: 'user-js-unreadable' }
  }
}

let temporaryCounter = 0

function replaceAtomically(path: string, text: string): FirefoxPrefError | null {
  temporaryCounter += 1
  const temporary = `${path}.ddn-${String(process.pid)}-${String(temporaryCounter)}.tmp`
  try {
    writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    renameSync(temporary, path)
    return null
  } catch {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // The original user.js is untouched; a stale temp file is the only cost.
    }
    return 'user-js-write-failed'
  }
}

function writeBlock(path: string, value: boolean | null): FirefoxPrefError | null {
  const current = readUserJs(path)
  if (!current.ok) return current.error
  const pattern = blockPattern()
  const present = pattern.test(current.text)
  if (value === null) {
    if (!present) return null
    return replaceAtomically(path, current.text.replace(pattern, '\n'))
  }
  const block = `${BLOCK_START}\nuser_pref("${FIREFOX_NOTIFICATION_PREF}", ${value ? 'true' : 'false'});\n${BLOCK_END}`
  if (present) return replaceAtomically(path, current.text.replace(pattern, `\n${block}\n`))
  return replaceAtomically(path, `${current.text.replace(/\s*$/, '')}\n\n${block}\n`)
}

function snapshotOf(
  profile: Profile | undefined,
  supported: boolean,
  local: boolean,
): FirefoxPrefSnapshot {
  const base = {
    available: profile !== undefined,
    writable: false,
    local,
    profile: profile?.name ?? null,
    configured: false,
    managed: false,
    value: null as boolean | null,
    reason: null as FirefoxPrefReason | null,
  }
  if (!supported) return { ...base, available: false, reason: 'not-windows' }
  if (!local) return { ...base, reason: 'remote' }
  if (profile === undefined) return { ...base, available: false, reason: 'no-profile' }

  const user = readUserJs(join(profile.path, 'user.js'))
  const prefs = readSmall(join(profile.path, 'prefs.js'), MAX_PREFS_JS_BYTES)
  if (!user.ok) {
    const value = readPref(prefs)
    return {
      ...base,
      available: true,
      configured: value === false,
      value,
      reason: 'user-js-unreadable',
    }
  }
  const effective = effectiveUserPref(user.text)
  const value = effective.value ?? readPref(prefs)
  return {
    ...base,
    available: true,
    writable: true,
    configured: value === false,
    managed: effective.managed,
    value,
    reason: null,
  }
}

/** Build the Firefox preference manager. */
export function createFirefoxPrefManager(options: FirefoxPrefOptions = {}): FirefoxPrefManager {
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const supported = platform === 'win32'
  const root = options.root ?? (supported ? rootFor(home, env) : null)
  const profiles = (): Profile[] => (root === null || !supported ? [] : profilesOf(root))

  return {
    status(statusOptions = {}) {
      const local = statusOptions.local ?? true
      return snapshotOf(profiles()[0], supported, local)
    },
    apply(action, statusOptions = {}) {
      const local = statusOptions.local ?? true
      const profile = profiles()[0]
      const snapshot = snapshotOf(profile, supported, local)
      if (!supported || !local || profile === undefined) {
        return { snapshot, profilePath: null }
      }
      const error = writeBlock(join(profile.path, 'user.js'), action === 'set' ? false : null)
      return {
        snapshot: snapshotOf(profile, supported, local),
        profilePath: error === null ? profile.path : null,
        ...(error === null ? {} : { error }),
      }
    },
  }
}
