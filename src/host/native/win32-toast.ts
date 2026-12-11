// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The Windows toast backend.
 *
 * Two Windows facts shape this module. An unpackaged process has no package
 * identity, so its AppUserModelId must exist under HKCU before the toast
 * manager will show anything for it. A toast click activates a protocol
 * handler in another process, so `dsh-notify:` is registered once to a fixed
 * PowerShell command that forwards the capability token to the host instead
 * of letting the shell open a browser tab.
 *
 * WinRT has no dependency-free binding for Node, so each toast is shown by a
 * short-lived PowerShell process. The toast XML travels on that process's
 * stdin and never on its command line: local processes can read command
 * lines, and the XML carries the notification text. The helper script itself
 * is a constant, written once to a private temp directory and removed on
 * dispose; no user text is ever written into it.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ROUTE_PREFIX } from '../../shared/contract.ts'
import type {
  BackendResult,
  ClickStatus,
  LaunchStatus,
  NativeDiagnostics,
  NotificationBackend,
  NotificationItem,
} from './backend.ts'
import { ProcessPool } from './process-pool.ts'
import { windowsPowerShellPath, windowsRegPath } from './system-paths.ts'

/** HKCU key that gives the unpackaged process a display identity. */
const APP_ID = 'DSH'

/** Name shown above a toast; changing it does not change the history identity. */
const APP_DISPLAY_NAME = 'DeepSeek Harness'

/** The system toast sound; the OS owns the actual wave file. */
const DEFAULT_SOUND = 'ms-winsoundevent:Notification.Default'

/**
 * Upper bound for clearing the app's toast history at shutdown.
 *
 * The host allows five seconds for the whole disposal and the helper normally
 * answers in under one.
 */
const CLEAR_TIMEOUT_MS = 3_000

/** Protocol the toast launch uses; the handler is a fixed PowerShell command. */
const CLICK_SCHEME = 'dsh-notify'

/**
 * Marks the protocol key as ours. Written with every registration and required
 * before an uninstall deletes the key, so a same-named key owned by another
 * program is reported instead of overwritten or removed.
 */
const REGISTRY_OWNER = 'yunaxis:dsh-desktop-notify'

/** Longest activation URL accepted into a toast; keeps the registry value and XML bounded. */
const ACTIVATION_URL_MAX = 2048

/** Every child process gets a timeout; a stuck COM call must not accumulate. */
const PROCESS_TIMEOUT_MS = 10_000

/**
 * Toast shows are the only unbounded process source: one PowerShell each, any
 * number of callers. Three concurrent helpers keep the peak bounded without
 * serializing a normal burst.
 */
const TOAST_CONCURRENCY = 3

/** How many shows may wait for a slot; more than this is refused at once. */
const TOAST_QUEUE_DEPTH = 8

/** A show that could not start within this window is stale and is dropped. */
const TOAST_QUEUE_WAIT_MS = 5_000

/** A failed registration is not retried on every show; it costs four `reg.exe` runs. */
const REGISTRATION_RETRY_MS = 30_000

/** Registry reads and writes are local and cheap; still bounded. */
const REGISTRY_TIMEOUT_MS = 5_000

/** Captured stdout is diagnostic only, so it stays bounded. */
const OUTPUT_CAP = 8 * 1024

const HELPER_FILE = 'toast.ps1'

/** Temp directory prefix; dispose only deletes a directory carrying it. */
const HELPER_DIRECTORY_PREFIX = 'dsh-ddn-'

/** Toast tags are identifiers, not user text; the cap is the Windows tag limit. */
const TAG_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/

const POWERSHELL_FLAGS = [
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle',
  'Hidden',
  '-ExecutionPolicy',
  'Bypass',
] as const

const CLICK_SCRIPT_URL = new URL('../../../assets/notify-click.ps1', import.meta.url)

/**
 * The helper runs once per toast. It is ASCII-only on purpose: Windows
 * PowerShell 5.1 reads a BOM-less script with the ANSI code page, so a
 * non-ASCII constant would be mangled before it ever reached WinRT.
 */
const TOAST_HELPER_SCRIPT = `param(
  [string]$Aumid = 'DSH',
  [string]$Tag = '',
  [switch]$Probe,
  [switch]$Clear
)
$ErrorActionPreference = 'Stop'
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::GetDefault().CreateToastNotifier($Aumid)
  if ($Clear) {
    [Windows.UI.Notifications.ToastNotificationManager]::History.Clear($Aumid)
    [Console]::Out.WriteLine('cleared')
    exit 0
  }
  if ($Probe) {
    [Console]::Out.WriteLine([string]$notifier.Setting)
    exit 0
  }
  $stdinStream = [Console]::OpenStandardInput()
  $reader = New-Object System.IO.StreamReader($stdinStream, (New-Object System.Text.UTF8Encoding $false))
  $xmlText = $reader.ReadToEnd()
  $reader.Dispose()
  if ([string]::IsNullOrWhiteSpace($xmlText)) { throw 'empty toast xml' }
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($xmlText)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
  if ($Tag.Length -gt 0) { $toast.Tag = $Tag }
  $notifier.Show($toast)
  [Console]::Out.WriteLine('shown')
  exit 0
} catch {
  [Console]::Error.WriteLine('toast-helper: ' + $_.Exception.GetType().Name)
  exit 1
}
`

/** One value the backend must write for a toast to be shown and clicked. */
export interface RegistryWrite {
  /** Full HKCU key path understood by `reg.exe`. */
  readonly key: string
  /** Value name, or `null` for a key's default value. */
  readonly value: string | null
  /** `REG_SZ` data. Never includes notification text. */
  readonly data: string
}

/** A process the backend may start, described as data rather than as a shell line. */
export interface ProcessRequest {
  readonly file: string
  readonly args: readonly string[]
  /** Written to stdin; `undefined` closes stdin immediately. */
  readonly stdin?: string
  readonly timeoutMs: number
}

/** Final state of one child process. */
export type ProcessOutcomeKind = 'ok' | 'exit' | 'timeout' | 'cancelled' | 'error' | 'overloaded'

/** Result of one child process, without stderr (it may quote user text). */
export interface ProcessOutcome {
  readonly kind: ProcessOutcomeKind
  readonly code: number | null
  /** Bounded stdout; registry read-back uses it. */
  readonly stdout: string
}

/** The OS boundary, injectable so tests never start PowerShell or reg.exe. */
export interface Win32ProcessRunner {
  run(request: ProcessRequest, signal: AbortSignal): Promise<ProcessOutcome>
}

/** Construction seam; production passes neither field. */
export interface Win32ToastOptions {
  /** Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Defaults to a `spawn`-based runner with a hard timeout. */
  readonly processes?: Win32ProcessRunner
  /** Defaults to `Date.now`; only the registration retry window reads it. */
  readonly now?: () => number
  /**
   * File that records the loopback port this process serves. Production passes
   * `windowsActivationPortFile()`; tests leave it unset so they never touch the
   * real profile.
   */
  readonly portFile?: string
}

const FAILURE_REGISTRATION = { ok: false, reason: 'registration-failed' } as const
const FAILURE_TEXT_INVALID = { ok: false, reason: 'text-invalid' } as const
const FAILURE_TEXT_EMPTY = { ok: false, reason: 'text-empty' } as const
const FAILURE_ACTIVATION = { ok: false, reason: 'activation-url-invalid' } as const
const FAILURE_HELPER = { ok: false, reason: 'helper-unavailable' } as const
const FAILURE_PLATFORM = { ok: false, reason: 'unsupported-platform' } as const
const FAILURE_DISPOSED = { ok: false, reason: 'disposed' } as const

/** Escape one XML text node or attribute value; order matters (`&` first). */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * True when the value cannot appear in XML 1.0 text.
 *
 * Tab, line feed and carriage return are legal XML and survive into a toast;
 * the remaining C0/C1 controls, lone surrogates, and U+FFFE/U+FFFF are not.
 * The domain layer already collapses user text to one line; this is the
 * backend's own boundary, so a caller cannot hand WinRT a document that fails
 * to parse (WinRT only reports an opaque HRESULT).
 */
export function hasInvalidXmlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) continue
    if (codePoint < 0x20) return true
    if (codePoint >= 0x7f && codePoint <= 0x9f) return true
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return true
    if (codePoint === 0xfffe || codePoint === 0xffff) return true
  }
  return false
}

/** One toast's XML input; every field has already been validated. */
export interface ToastXmlInput {
  readonly title: string
  readonly body: string
  /**
   * Browser landing URL, `dsh://open`, or `null` for a notification with no
   * click target. A custom scheme is not used for a browser landing URL:
   * Windows 11 unpackaged toasts do not deliver one on a real click.
   */
  readonly launch: string | null
  /** Already-validated `file:` URI for the app logo, or `null`. */
  readonly iconSrc?: string | null
}

/** Build a `ToastGeneric` document, with or without an activation. */
export function buildToastXml(input: ToastXmlInput): string {
  const activation =
    input.launch === null ? '' : ` activationType="protocol" launch="${escapeXml(input.launch)}"`
  const icon =
    input.iconSrc === undefined || input.iconSrc === null
      ? ''
      : `<image placement="appLogoOverride" src="${escapeXml(input.iconSrc)}"/>`
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    `<toast${activation}>` +
    '<visual><binding template="ToastGeneric">' +
    `<text>${escapeXml(input.title)}</text>` +
    `<text>${escapeXml(input.body)}</text>` +
    `${icon}` +
    '</binding></visual>' +
    `<audio src="${DEFAULT_SOUND}"/>` +
    '</toast>'
  )
}

/**
 * Turn the host-issued activation URL into the toast's launch value.
 *
 * Windows 11 does not deliver a custom scheme from an unpackaged toast to the
 * registered protocol handler: a real click is a no-op even though
 * `Start-Process dsh-notify:...` works. The toast therefore opens the default
 * browser at the loopback `/click` landing page; the host decides whether to
 * deliver to an attached page or redirect to the authenticated deep link.
 * `/click` is GET, unlike the POST-only `/activate`.
 */
export function toastLaunch(activationUrl: string): string | null {
  if (activationUrl.length === 0 || activationUrl.length > ACTIVATION_URL_MAX) return null
  if (hasInvalidXmlCharacter(activationUrl)) return null
  if (activationUrl === 'dsh://open') return activationUrl
  let url: URL
  try {
    url = new URL(activationUrl)
  } catch {
    return null
  }
  if (!isLoopbackUrl(url, `${ROUTE_PREFIX}/activate`)) return null
  url.pathname = `${ROUTE_PREFIX}/click`
  return url.toString()
}

function isLoopbackUrl(url: URL, pathname: string): boolean {
  if (url.protocol !== 'http:') return false
  if (url.hostname !== '127.0.0.1') return false
  // Any loopback port is valid; an empty port is the default HTTP port.
  if (url.username !== '' || url.password !== '') return false
  if (url.hash !== '') return false
  if (url.pathname !== pathname) return false
  // The click route accepts only the token; extra parameters would make the
  // toast launch disagree with the host's parsed request.
  return /^\?t=[A-Za-z0-9._~-]{1,2048}$/.test(url.search)
}

/**
 * The loopback port a toast click targets, or null when the URL is not one the
 * click handler accepts. The port is recorded for the protocol forwarder so a
 * hostile `dsh-notify:` link cannot choose its own target.
 */
export function activationPort(activationUrl: string): number | null {
  let url: URL
  try {
    url = new URL(activationUrl)
  } catch {
    return null
  }
  if (!isLoopbackUrl(url, `${ROUTE_PREFIX}/activate`)) return null
  return url.port === '' ? 80 : Number(url.port)
}

/**
 * Where this process records the port it listens on for the protocol
 * forwarder. Null on hosts without a Windows profile.
 */
export function windowsActivationPortFile(): string | null {
  const base = process.env.LOCALAPPDATA
  if (base === undefined || base === '') return null
  return join(base, 'dsh-desktop-notify', 'activate-port')
}

/**
 * Keep a usable tag for toast replacement.
 *
 * The tag is passed as a process argument, so it is restricted to the charset
 * the delivery generator produces; a malformed tag falls back to the delivery
 * id instead of putting arbitrary text on the command line.
 */
export function toastTag(rawTag: string, deliveryId: string): string {
  if (TAG_PATTERN.test(rawTag)) return rawTag
  const fallback = `ddn:${deliveryId.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 60)}`
  return fallback === 'ddn:' ? '' : fallback
}

/**
 * The protocol command value. The shape is fixed by the docs: a URI is only
 * ever an argument to a script, never text spliced into a command.
 */
export function protocolCommand(scriptPath: string): string | null {
  if (scriptPath.length === 0 || scriptPath.length > 1024) return null
  if (hasUnsafeCommandPathCharacter(scriptPath)) return null
  // The shell launches this value when the protocol fires, so the interpreter
  // is addressed by its system path instead of being resolved through PATH.
  const shell = windowsPowerShellPath()
  if (hasUnsafeCommandPathCharacter(shell)) return null
  return `"${shell}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptPath}" "%1"`
}

function hasUnsafeCommandPathCharacter(value: string): boolean {
  // Quotes would end the argument; `%` would collide with the `%1` placeholder;
  // any control character would break the one-line REG_SZ value.
  if (value.includes('"') || value.includes('%')) return true
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint < 0x20) return true
    if (codePoint >= 0x7f && codePoint <= 0x9f) return true
  }
  return false
}

/** The registry identity the OS needs to accept a toast for this app. */
export function identityWrites(): readonly RegistryWrite[] {
  return [
    {
      key: `HKCU\\Software\\Classes\\AppUserModelId\\${APP_ID}`,
      value: 'DisplayName',
      data: APP_DISPLAY_NAME,
    },
  ]
}

/** The protocol handler a toast click follows; optional for display. */
export function clickWrites(scriptPath: string): readonly RegistryWrite[] | null {
  const command = protocolCommand(scriptPath)
  if (command === null) return null
  const schemeKey = `HKCU\\Software\\Classes\\${CLICK_SCHEME}`
  return [
    { key: schemeKey, value: null, data: `URL:${CLICK_SCHEME} Protocol` },
    { key: schemeKey, value: 'URL Protocol', data: '' },
    { key: schemeKey, value: 'Owner', data: REGISTRY_OWNER },
    { key: `${schemeKey}\\shell\\open\\command`, value: null, data: command },
  ]
}

/** Everything `probe()` must ensure before a toast can be shown and clicked. */
export function registryWrites(scriptPath: string): readonly RegistryWrite[] | null {
  const click = clickWrites(scriptPath)
  if (click === null) return null
  return [...identityWrites(), ...click]
}

/** Exact `reg.exe add` argv for one write; no shell quoting is involved. */
export function regAddArgs(write: RegistryWrite): readonly string[] {
  const valueArgs = write.value === null ? ['/ve'] : ['/v', write.value]
  return ['add', write.key, ...valueArgs, '/t', 'REG_SZ', '/d', write.data, '/f']
}

/** Exact `reg.exe query` argv for one read-back. */
export function regQueryArgs(key: string, value: string | null): readonly string[] {
  return value === null ? ['query', key, '/ve'] : ['query', key, '/v', value]
}

/**
 * Read one `reg.exe query` value.
 *
 * The table columns are four spaces wide. A `(Default)` label is localized by
 * Windows, so the default value is identified by position (a `/ve` query
 * prints exactly one row) rather than by its label; named values are matched
 * exactly because `URL Protocol` shares the key with the default value.
 */
export function parseRegQueryValue(stdout: string, value: string | null): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^ {4}(.*?) {4}REG_SZ {4}(.*)$/.exec(line)
    if (match === null) continue
    if (value === null) return match[2] ?? ''
    if (match[1] === value) return match[2] ?? ''
  }
  return null
}

/** The production child-process runner; every call is killed on timeout or abort. */
function createSpawnRunner(): Win32ProcessRunner {
  return {
    run(request, signal) {
      return new Promise<ProcessOutcome>((resolveOutcome) => {
        let settled = false
        let timedOut = false
        let stdout = ''
        let timer: ReturnType<typeof setTimeout> | undefined
        let child: ReturnType<typeof spawn>
        const finish = (kind: ProcessOutcomeKind, code: number | null): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          resolveOutcome({ kind, code, stdout })
        }
        const onAbort = (): void => {
          child.kill('SIGKILL')
        }
        try {
          child = spawn(request.file, [...request.args], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        } catch {
          resolveOutcome({ kind: 'error', code: null, stdout: '' })
          return
        }
        timer = setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
        }, request.timeoutMs)
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
        child.stdout?.on('data', (chunk: Buffer) => {
          if (stdout.length >= OUTPUT_CAP) return
          stdout += chunk.toString('utf8').slice(0, OUTPUT_CAP - stdout.length)
        })
        // Drained so a noisy helper cannot block on a full pipe; never logged.
        child.stderr?.on('data', () => undefined)
        child.stdin?.on('error', () => undefined)
        child.on('error', () => finish('error', null))
        child.on('close', (code) => {
          if (timedOut) finish('timeout', code)
          else if (signal.aborted) finish('cancelled', code)
          else if (code === 0) finish('ok', 0)
          else if (code === null) finish('error', null)
          else finish('exit', code)
        })
        if (request.stdin === undefined) child.stdin?.end()
        else child.stdin?.end(request.stdin, 'utf8')
      })
    },
  }
}

class Win32ToastBackend implements NotificationBackend {
  readonly kind = 'win32-toast' as const

  private readonly platform: NodeJS.Platform
  private readonly runner: Win32ProcessRunner
  private readonly now: () => number
  private readonly portFile: string | undefined
  /** The port already written to `portFile`; null before the first write. */
  private portFileWritten: number | null = null
  private readonly pool = new ProcessPool({
    maxActive: TOAST_CONCURRENCY,
    maxQueued: TOAST_QUEUE_DEPTH,
    queueWaitMs: TOAST_QUEUE_WAIT_MS,
  })

  private readonly powershellPath = windowsPowerShellPath()
  private readonly regPath = windowsRegPath()

  private identityOk = false
  private identity: Promise<boolean> | undefined
  /** When the last identity write failed; a retry waits out the window. */
  private identityFailedAt = 0
  private clickOk = false
  private click: Promise<boolean> | undefined
  /** When the last click registration failed; a retry waits out the window. */
  private clickFailedAt = 0
  /** The protocol key is owned by another program; registration must not adopt it. */
  private clickConflicted = false
  /** Why the last probe failed; exposed through `/status` while it stays down. */
  private unavailableReason: string | null = null
  /** The platform setting read by the last successful probe. */
  private setting: string | null = null
  /** Whether the desktop `dsh://` entrance was observed as registered. */
  private launch: LaunchStatus = 'unknown'
  private lastError: NativeDiagnostics['lastError'] = null
  private probeSucceeded = false
  /** Whether a show helper actually started; a shutdown clear is only needed then. */
  private showStarted = false
  /** Set before the pool closes, so an admitted show cannot start afterwards. */
  private stopping = false
  private helper: Promise<string> | undefined
  private tempDirectory: string | undefined
  /** The icon asset does not change, so its `file:` URI is resolved once. */
  private iconSource: { readonly path: string; readonly uri: string | null } | null = null
  private disposing: Promise<void> | undefined
  private disposed = false

  private readonly active = new Set<AbortController>()
  private readonly pending = new Set<Promise<void>>()

  constructor(options: Win32ToastOptions) {
    this.platform = options.platform ?? process.platform
    this.runner = options.processes ?? createSpawnRunner()
    this.now = options.now ?? Date.now
    this.portFile = options.portFile
  }

  /**
   * Record the port this process serves so the protocol forwarder only sends a
   * token back to it. Best effort: the toast never waits on this write.
   */
  private recordClickPort(activationUrl: string | null): void {
    if (this.portFile === undefined || activationUrl === null) return
    const port = activationPort(activationUrl)
    if (port === null || this.portFileWritten === port) return
    this.portFileWritten = port
    const path = this.portFile
    void mkdir(dirname(path), { recursive: true })
      .then(() => writeFile(path, `${port}\n`, 'utf8'))
      .catch(() => {
        if (this.portFileWritten === port) this.portFileWritten = null
      })
  }

  /**
   * Register the display identity (best-effort click handler), then read the
   * Windows notification setting in a throwaway PowerShell process.
   *
   * Only the identity gates display: a toast whose protocol handler could not
   * be registered is still shown, and `clickStatus()` reports `failed`.
   */
  async probe(): Promise<boolean> {
    if (this.disposed || this.platform !== 'win32') return false
    if (this.probeSucceeded) return true
    try {
      if (!(await this.ensureIdentity())) {
        this.unavailableReason = 'registration-failed'
        return false
      }
      // The click handler is optional; a failure only shows in the status.
      void this.ensureClick()
      if (this.disposed) return false
      const helper = await this.prepareHelper()
      if (helper === null) {
        this.unavailableReason = 'helper-unavailable'
        return false
      }
      const outcome = await this.runProcess({
        file: this.powershellPath,
        args: [...POWERSHELL_FLAGS, '-File', helper, '-Probe', '-Aumid', APP_ID],
        timeoutMs: PROCESS_TIMEOUT_MS,
      })
      if (outcome.kind !== 'ok') {
        this.unavailableReason = `toast-${outcome.kind}`
        return false
      }
      // `CreateToastNotifier(...).Setting` is the only cheap signal that the
      // OS will actually display; a disabled app/user/group policy shows up
      // here instead of silently accepting `Show`.
      const setting = outcome.stdout.trim()
      if (setting !== 'Enabled') {
        this.unavailableReason = 'notifications-disabled'
        this.setting = setting
        return false
      }
      this.setting = setting
      this.launch = await this.probeLaunch()
      this.unavailableReason = null
      this.probeSucceeded = true
      return true
    } catch {
      this.unavailableReason = 'probe-failed'
      return false
    }
  }

  /**
   * Whether the shell has a `dsh://` handler. A desktop toast's launch value is
   * `dsh://open`; when that entrance is absent the toast still displays but the
   * click is inert, so `/status` reports `launch: unavailable` instead of
   * silently promising a working click.
   */
  private async probeLaunch(): Promise<LaunchStatus> {
    const outcome = await this.runProcess({
      file: this.regPath,
      args: ['query', 'HKCU\\Software\\Classes\\dsh', '/v', 'URL Protocol'],
      timeoutMs: REGISTRY_TIMEOUT_MS,
    })
    return outcome.kind === 'ok' && outcome.stdout.trim() !== '' ? 'available' : 'unavailable'
  }

  clickStatus(): ClickStatus {
    if (this.platform !== 'win32') return 'unsupported'
    if (this.clickConflicted) return 'failed'
    if (this.clickOk) return 'ready'
    if (this.clickFailedAt !== 0) return 'failed'
    return 'pending'
  }

  launchStatus(): LaunchStatus {
    return this.platform === 'win32' ? this.launch : 'unknown'
  }

  describe(): NativeDiagnostics {
    return {
      identity: this.identityOk ? { aumid: APP_ID, source: 'registry' } : null,
      setting: this.setting,
      launch: this.launchStatus(),
      lastError: this.lastError,
    }
  }

  private recordError(stage: 'registration' | 'show' | 'history', code: string): void {
    this.lastError = { stage, code, atMs: this.now() }
  }

  /** The reason the last probe failed, or `null` when it succeeded. */
  unavailable(): string | null {
    return this.unavailableReason
  }

  async show(item: NotificationItem): Promise<BackendResult> {
    if (this.disposed || this.stopping) return FAILURE_DISPOSED
    if (this.platform !== 'win32') return FAILURE_PLATFORM
    if (hasInvalidXmlCharacter(item.title) || hasInvalidXmlCharacter(item.body)) {
      return FAILURE_TEXT_INVALID
    }
    if (item.title.trim() === '' && item.body.trim() === '') return FAILURE_TEXT_EMPTY
    const launch = item.activationUrl === null ? null : toastLaunch(item.activationUrl)
    if (item.activationUrl !== null && launch === null) return FAILURE_ACTIVATION
    this.recordClickPort(item.activationUrl)
    const iconSrc = this.iconUriFor(item.iconPath)
    const xml = buildToastXml({ title: item.title, body: item.body, launch, iconSrc })
    // The identity is required for the OS to accept the toast; the click
    // handler is not. The first show pays for both, the click one in the
    // background, so a broken protocol never costs the notification.
    if (!(await this.ensureIdentity())) {
      this.recordError('registration', 'registration-failed')
      return FAILURE_REGISTRATION
    }
    void this.ensureClick()
    if (this.disposed) return FAILURE_DISPOSED
    const helper = await this.prepareHelper()
    if (helper === null) return FAILURE_HELPER
    if (this.disposed) return FAILURE_DISPOSED
    const tag = toastTag(item.tag, item.deliveryId)
    const args = [...POWERSHELL_FLAGS, '-File', helper, '-Aumid', APP_ID]
    if (tag !== '') args.push('-Tag', tag)
    const outcome = await this.runShowProcess({
      file: this.powershellPath,
      args,
      stdin: xml,
      timeoutMs: PROCESS_TIMEOUT_MS,
    })
    if (outcome.kind === 'ok') {
      this.lastError = null
      return { ok: true }
    }
    this.recordError('show', `toast-${outcome.kind}`)
    return { ok: false, reason: `toast-${outcome.kind}` }
  }

  /**
   * Remove this app's toasts from the notification center.
   *
   * The host calls it on a normal shutdown; an abnormal termination leaves the
   * OS history untouched because this process no longer runs. The call is
   * terminal: it refuses waiting shows, aborts running ones, and closes the
   * pool, so nothing can reach the history after it.
   */
  async clearHistory(): Promise<boolean> {
    if (this.disposed || this.platform !== 'win32') return false
    // Nothing may be showing or waiting while the history is cleared: a toast
    // that landed after `History.Clear` would survive the shutdown it was
    // meant to be removed by.
    await this.stopShowing()
    // A show that started but whose success flag has not been written yet is
    // exactly the toast a clear must not miss.
    if (!this.showStarted) return true
    const helper = await this.prepareHelper()
    if (helper === null) return false
    const outcome = await this.runProcess({
      file: this.powershellPath,
      args: [...POWERSHELL_FLAGS, '-File', helper, '-Clear', '-Aumid', APP_ID],
      timeoutMs: CLEAR_TIMEOUT_MS,
    })
    if (outcome.kind === 'ok') {
      this.lastError = null
      return true
    }
    this.recordError('history', `clear-${outcome.kind}`)
    return false
  }

  dispose(): Promise<void> {
    this.disposing ??= this.disposeOnce()
    return this.disposing
  }

  /** Refuse waiting shows, abort running ones, and wait for them to settle. */
  private async stopShowing(): Promise<void> {
    this.stopping = true
    this.pool.close()
    for (const controller of this.active) controller.abort()
    await Promise.all([...this.pending])
  }

  private async disposeOnce(): Promise<void> {
    this.disposed = true
    await this.stopShowing()
    await this.removeHelper()
  }

  /**
   * The `file:` URI of the notification icon.
   *
   * The asset ships with the plugin and does not change, so the existence
   * check runs once per path instead of once per toast.
   */
  private iconUriFor(path: string | null): string | null {
    if (path === null) return null
    if (this.iconSource?.path === path) return this.iconSource.uri
    const uri = existsSync(path) ? pathToFileURL(path).href : null
    this.iconSource = { path, uri }
    return uri
  }

  private async ensureIdentity(): Promise<boolean> {
    if (this.identityOk) return true
    // A broken registry is not retried on every show: one failed attempt costs
    // a few synchronous `reg.exe` runs, and a caller in a loop would spawn them
    // without bound. The window is short enough that a manual fix is picked up
    // without a restart.
    if (this.identityFailedAt !== 0 && this.now() - this.identityFailedAt < REGISTRATION_RETRY_MS) {
      return false
    }
    this.identity ??= this.writeValues(identityWrites())
      .then((ok) => {
        this.identityOk = ok
        if (!ok) this.identityFailedAt = this.now()
        return ok
      })
      .finally(() => {
        this.identity = undefined
      })
    return this.identity
  }

  private async ensureClick(): Promise<boolean> {
    if (this.clickOk) return true
    if (this.clickFailedAt !== 0 && this.now() - this.clickFailedAt < REGISTRATION_RETRY_MS) {
      return false
    }
    this.click ??= this.registerClick()
      .then((ok) => {
        this.clickOk = ok
        if (!ok) this.clickFailedAt = this.now()
        return ok
      })
      .finally(() => {
        this.click = undefined
      })
    return this.click
  }

  private async registerClick(): Promise<boolean> {
    // The script is the only executable part of the click path; a registration
    // pointing at a missing file would turn every click into a no-op.
    const scriptPath = fileURLToPath(CLICK_SCRIPT_URL)
    if (!existsSync(scriptPath)) return false
    const writes = clickWrites(scriptPath)
    if (writes === null) return false
    if (!(await this.ownsClickKey())) return false
    return this.writeValues(writes)
  }

  /**
   * A key carrying another program's owner is left untouched: overwriting it
   * would break that program's links, and an uninstall would delete its key.
   */
  private async ownsClickKey(): Promise<boolean> {
    const outcome = await this.runProcess({
      file: this.regPath,
      args: regQueryArgs(`HKCU\\Software\\Classes\\${CLICK_SCHEME}`, 'Owner'),
      timeoutMs: REGISTRY_TIMEOUT_MS,
    })
    if (outcome.kind !== 'ok') {
      this.clickConflicted = false
      return true
    }
    const owner = parseRegQueryValue(outcome.stdout, 'Owner')
    this.clickConflicted = owner !== null && owner !== REGISTRY_OWNER
    return !this.clickConflicted
  }

  /**
   * Delete the protocol key this plugin owns.
   *
   * Only the click helper is removed: the AUMID key stays valid for an
   * installed plugin and clearing history happens on disposal. The owner check
   * makes the call a no-op for a key another program owns.
   */
  async unregister(): Promise<boolean> {
    if (this.platform !== 'win32') return false
    try {
      if (!(await this.ownsClickKey()) || this.clickConflicted) return false
      const outcome = await this.runProcess({
        file: this.regPath,
        args: ['delete', `HKCU\\Software\\Classes\\${CLICK_SCHEME}`, '/f'],
        timeoutMs: REGISTRY_TIMEOUT_MS,
      })
      if (outcome.kind !== 'ok') return false
      this.clickOk = false
      this.clickFailedAt = 0
      return true
    } catch {
      return false
    }
  }

  /** Apply every write, then read each one back and compare exactly. */
  private async writeValues(writes: readonly RegistryWrite[]): Promise<boolean> {
    try {
      for (const write of writes) {
        const outcome = await this.runProcess({
          file: this.regPath,
          args: regAddArgs(write),
          timeoutMs: REGISTRY_TIMEOUT_MS,
        })
        if (outcome.kind !== 'ok') return false
      }
      for (const write of writes) {
        const outcome = await this.runProcess({
          file: this.regPath,
          args: regQueryArgs(write.key, write.value),
          timeoutMs: REGISTRY_TIMEOUT_MS,
        })
        if (outcome.kind !== 'ok') return false
        if (parseRegQueryValue(outcome.stdout, write.value) !== write.data) return false
      }
      return true
    } catch {
      return false
    }
  }

  private async prepareHelper(): Promise<string | null> {
    try {
      return await this.helperScript()
    } catch {
      return null
    }
  }

  private helperScript(): Promise<string> {
    if (this.helper === undefined) {
      const created = this.writeHelperScript()
      this.helper = created.catch((error: unknown) => {
        this.helper = undefined
        throw error
      })
    }
    return this.helper
  }

  private async writeHelperScript(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), HELPER_DIRECTORY_PREFIX))
    this.tempDirectory = directory
    const file = join(directory, HELPER_FILE)
    try {
      await writeFile(file, TOAST_HELPER_SCRIPT, { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      this.tempDirectory = undefined
      await this.removeTempDirectory(directory)
      throw error
    }
    return file
  }

  private async removeHelper(): Promise<void> {
    if (this.helper !== undefined) {
      try {
        await this.helper
      } catch {
        // Creation failed; the directory (if any) is removed below.
      }
    }
    const directory = this.tempDirectory
    if (directory === undefined) return
    this.tempDirectory = undefined
    await this.removeTempDirectory(directory)
  }

  private async removeTempDirectory(directory: string): Promise<void> {
    // Only ever delete the directory mkdtemp created under the OS temp root;
    // a path-computing mistake must not reach an unrelated directory.
    if (!basename(directory).startsWith(HELPER_DIRECTORY_PREFIX)) return
    if (resolve(dirname(directory)) !== resolve(tmpdir())) return
    await unlink(join(directory, HELPER_FILE)).catch(() => undefined)
    await rmdir(directory).catch(() => undefined)
  }

  private async runProcess(request: ProcessRequest): Promise<ProcessOutcome> {
    if (this.disposed) return { kind: 'cancelled', code: null, stdout: '' }
    const controller = new AbortController()
    this.active.add(controller)
    const tracked = this.runner
      .run(request, controller.signal)
      .catch((): ProcessOutcome => ({ kind: 'error', code: null, stdout: '' }))
    const settled = tracked.then(() => undefined)
    this.pending.add(settled)
    try {
      return await tracked
    } finally {
      this.active.delete(controller)
      this.pending.delete(settled)
    }
  }

  /**
   * Run one toast helper through the concurrency gate.
   *
   * Registry reads, the probe and the shutdown clear stay outside: they are
   * one-shot per process, and a probe queued behind a full show queue could
   * deadlock the first notification.
   */
  private async runShowProcess(request: ProcessRequest): Promise<ProcessOutcome> {
    if (this.stopping) return { kind: 'cancelled', code: null, stdout: '' }
    const result = await this.pool.run<ProcessOutcome>(() => {
      // A slot can be granted after `stopShowing` already closed the pool: the
      // task body is the last moment that can still refuse to spawn.
      if (this.stopping) return Promise.resolve({ kind: 'cancelled', code: null, stdout: '' })
      this.showStarted = true
      return this.runProcess(request)
    })
    if (result.kind === 'ran') return result.value
    return { kind: 'overloaded', code: null, stdout: '' }
  }
}

/** Create the Windows toast backend; the composition root calls this only on win32. */
export function createWin32ToastBackend(options: Win32ToastOptions = {}): NotificationBackend {
  return new Win32ToastBackend(options)
}
