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
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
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
const MAX_INI_BYTES = 1024 * 1024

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
  const comparableAbsolute = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  const comparableBase = process.platform === 'win32' ? base.toLowerCase() : base
  return (
    comparableAbsolute === comparableBase ||
    comparableAbsolute.startsWith(`${comparableBase}${sep}`)
  )
}

/**
 * Resolve a directory to its real filesystem path.
 *
 * A lexical path inside the Firefox root can still point outside it through a
 * junction or symlink. The write target must be the resolved path, and it must
 * still be inside the resolved root.
 */
function realDirectory(path: string): string | null {
  try {
    const real = realpathSync(path)
    return statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

function profilesOf(root: string): Profile[] {
  const rootReal = realDirectory(root)
  if (rootReal === null) return []
  const profilesText = readTextFile(join(root, 'profiles.ini'), MAX_INI_BYTES)
  if (!profilesText.ok) return []
  const sections = parseIni(profilesText.text)
  let installDefaults: Set<string>
  const installsText = readTextFile(join(root, 'installs.ini'), MAX_INI_BYTES)
  if (installsText.ok) {
    const installs = parseIni(installsText.text)
    installDefaults = new Set(
      installs
        .map((section) => section.values.Default)
        .filter((value): value is string => value !== undefined && value.length > 0)
        .map((value) => resolve(root, value))
        .filter((value) => insideRoot(root, value))
        .map((value) => realDirectory(value))
        .filter((value): value is string => value !== null && insideRoot(rootReal, value)),
    )
  } else {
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
    // The directory is the required fact; prefs.js is optional. Resolving the
    // directory rejects a profile linked to a location outside the Firefox
    // root, which would otherwise let the write escape the reviewed target.
    const realPath = realDirectory(path)
    if (realPath === null || !insideRoot(rootReal, realPath)) continue
    let prefsMtime = 0
    try {
      prefsMtime = statSync(join(realPath, 'prefs.js')).mtimeMs
    } catch {
      // A profile without prefs.js is still a valid write target.
    }
    const name = section.values.Name ?? basename(realPath)
    profiles.push({
      name,
      path: realPath,
      default: section.values.Default === '1',
      installDefault: installDefaults.has(realPath),
      prefsMtime,
    })
  }
  return profiles.sort((left, right) => {
    if (left.installDefault !== right.installDefault) return left.installDefault ? -1 : 1
    if (left.default !== right.default) return left.default ? -1 : 1
    return right.prefsMtime - left.prefsMtime
  })
}

type TextRead =
  | { readonly ok: true; readonly text: string; readonly symlink: boolean }
  | { readonly ok: false; readonly error: 'missing' | 'too-large' | 'unreadable' }

/**
 * Read a UTF-8 text file without a path race.
 *
 * A final symlink is resolved once and reported to the caller; the bytes come
 * from the descriptor checked by `fstat`, not from a path that can change
 * between the check and the read. `O_NOFOLLOW` covers POSIX; comparing the
 * pre-open and descriptor identity covers the same race where the flag is
 * unavailable (Windows).
 */
function readTextFile(path: string, maxBytes: number): TextRead {
  let before: ReturnType<typeof lstatSync>
  try {
    before = lstatSync(path)
  } catch (error) {
    return {
      ok: false,
      error: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable',
    }
  }
  const symlink = before.isSymbolicLink()
  let target: string
  try {
    target = symlink ? realpathSync(path) : path
  } catch {
    return { ok: false, error: 'unreadable' }
  }
  let fd: number
  try {
    fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch {
    return { ok: false, error: 'unreadable' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { ok: false, error: 'unreadable' }
    if (!symlink && (stat.dev !== before.dev || stat.ino !== before.ino)) {
      return { ok: false, error: 'unreadable' }
    }
    if (stat.size > maxBytes) return { ok: false, error: 'too-large' }
    return { ok: true, text: readFileSync(fd, 'utf8'), symlink }
  } catch {
    return { ok: false, error: 'unreadable' }
  } finally {
    closeSync(fd)
  }
}

function readSmall(path: string, maxBytes: number): string | null {
  const result = readTextFile(path, maxBytes)
  return result.ok ? result.text : null
}

function prefPattern(): RegExp {
  return new RegExp(
    `^user_pref\\("${FIREFOX_NOTIFICATION_PREF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}",\\s*(true|false)\\);`,
    'gm',
  )
}

/**
 * Every assignment of the notification preference, including trailing
 * whitespace and the line break, so stripping leaves no blank residue.
 */
function prefLinePattern(): RegExp {
  return new RegExp(
    `^[\\t ]*user_pref\\("${FIREFOX_NOTIFICATION_PREF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}",\\s*(?:true|false)\\);?[\\t ]*\\r?\\n?`,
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
  | { readonly ok: true; readonly text: string; readonly symlink: boolean }
  | { readonly ok: false; readonly error: FirefoxPrefError }

function readUserJs(path: string): UserJsRead {
  const result = readTextFile(path, MAX_USER_JS_BYTES)
  if (result.ok) return result
  if (result.error === 'missing') return { ok: true, text: '', symlink: false }
  return {
    ok: false,
    error: result.error === 'too-large' ? 'user-js-too-large' : 'user-js-unreadable',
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

function writeBlock(path: string, value: boolean): FirefoxPrefError | null {
  const current = readUserJs(path)
  if (!current.ok) return current.error
  // Reading a symlinked user.js is safe; replacing the link is not. The
  // status still reports its value, but a write would silently break the link.
  if (current.symlink) return 'user-js-symlink'
  const pattern = blockPattern()
  const block = `${BLOCK_START}\nuser_pref("${FIREFOX_NOTIFICATION_PREF}", ${value ? 'true' : 'false'});\n${BLOCK_END}`
  // Firefox applies every `user_pref` line in file order, so a later line
  // would silently win over our block. Strip the managed block and every
  // other assignment before appending the single line that must be last.
  const withoutBlock = pattern.test(current.text)
    ? current.text.replace(pattern, '\n')
    : current.text
  const body = withoutBlock.replace(prefLinePattern(), '').replace(/\s*$/, '')
  const next = body === '' ? `${block}\n` : `${body}\n\n${block}\n`
  // A write counts as successful only when reading the result back shows the
  // requested value as effective; otherwise leave the file untouched.
  const written = effectiveUserPref(next)
  if (!written.managed || written.value !== value) return 'user-js-write-failed'
  return replaceAtomically(path, next)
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
    writable: !user.symlink,
    configured: value === false,
    managed: effective.managed,
    value,
    reason: user.symlink ? 'user-js-symlink' : null,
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
      const error = writeBlock(join(profile.path, 'user.js'), action !== 'set')
      return {
        snapshot: snapshotOf(profile, supported, local),
        profilePath: error === null ? profile.path : null,
        ...(error === null ? {} : { error }),
      }
    },
  }
}
