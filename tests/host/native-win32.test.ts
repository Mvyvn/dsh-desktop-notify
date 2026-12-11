// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { NotificationItem } from '../../src/host/native/backend.ts'
import { windowsPowerShellPath } from '../../src/host/native/system-paths.ts'
import {
  activationPort,
  buildToastXml,
  createWin32ToastBackend,
  escapeXml,
  hasInvalidXmlCharacter,
  type ProcessOutcome,
  type ProcessRequest,
  parseRegQueryValue,
  protocolCommand,
  regAddArgs,
  registryWrites,
  regQueryArgs,
  toastLaunch,
  toastTag,
  type Win32ProcessRunner,
} from '../../src/host/native/win32-toast.ts'

const NOW = 1_767_225_600_000
const AUMID_KEY = 'HKCU\\Software\\Classes\\AppUserModelId\\DSH'
const SCHEME_KEY = 'HKCU\\Software\\Classes\\dsh-notify'
const COMMAND_KEY = `${SCHEME_KEY}\\shell\\open\\command`
const FAILED: ProcessOutcome = { kind: 'exit', code: 1, stdout: '' }

function item(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    deliveryId: 'd_0123456789abcdef',
    title: '回复已完成',
    body: '会话 A 的本轮回复已完成。',
    tag: 'ddn:d_0123456789abcdef',
    activationUrl: 'http://127.0.0.1:3080/dnotify/activate?t=ddn1.payload.signature',
    iconPath: null,
    targetKind: 'session',
    createdAtMs: NOW,
    ...overrides,
  }
}

function readRegAdd(args: readonly string[]): { key: string; name: string; data: string } | null {
  const key = args[1]
  if (key === undefined) return null
  let name = '(Default)'
  let data = ''
  for (let index = 2; index < args.length; index += 1) {
    const token = args[index]
    if (token === '/v') {
      name = args[index + 1] ?? ''
      index += 1
    } else if (token === '/d') {
      data = args[index + 1] ?? ''
      index += 1
    }
  }
  return { key, name, data }
}

function readRegQuery(args: readonly string[]): { key: string; name: string } | null {
  const key = args[1]
  if (key === undefined) return null
  const slashValue = args.indexOf('/v')
  const name = args.includes('/ve') ? '(Default)' : (args[slashValue + 1] ?? '(Default)')
  return { key, name }
}

interface FakeOs {
  readonly runner: Win32ProcessRunner
  readonly requests: ProcessRequest[]
  readonly values: Map<string, Map<string, string>>
}

interface FakeOsOptions {
  readonly toast?: ProcessOutcome
  readonly probe?: ProcessOutcome
  readonly toastSetting?: string
  readonly failAdds?: boolean
  readonly failProtocolAdds?: boolean
}

/**
 * A faked OS boundary: registry writes land in a Map and queries render the
 * same four-space table `reg.exe` prints. Toast calls return the configured
 * outcome, so no real toast is ever shown.
 */
function createFakeOs(options: FakeOsOptions = {}): FakeOs {
  const values = new Map<string, Map<string, string>>()
  const requests: ProcessRequest[] = []
  const runner: Win32ProcessRunner = {
    async run(request) {
      requests.push(request)
      if (request.args[0] === 'add') {
        if (options.failAdds === true) return FAILED
        const key = request.args[1] ?? ''
        if (options.failProtocolAdds === true && !key.includes('AppUserModelId')) return FAILED
        const write = readRegAdd(request.args)
        if (write === null) return FAILED
        const bucket = values.get(write.key) ?? new Map<string, string>()
        bucket.set(write.name, write.data)
        values.set(write.key, bucket)
        return { kind: 'ok', code: 0, stdout: '' }
      }
      if (request.args[0] === 'query') {
        const query = readRegQuery(request.args)
        const data = query === null ? undefined : values.get(query.key)?.get(query.name)
        if (query === null || data === undefined) return FAILED
        return {
          kind: 'ok',
          code: 0,
          stdout: `\r\n${query.key}\r\n    ${query.name}    REG_SZ    ${data}\r\n\r\n`,
        }
      }
      if (request.args[0] === 'delete') {
        values.delete(request.args[1] ?? '')
        return { kind: 'ok', code: 0, stdout: '' }
      }
      if (request.args.includes('-Probe')) {
        return options.probe ?? { kind: 'ok', code: 0, stdout: options.toastSetting ?? 'Enabled' }
      }
      // A real toast helper fails when Windows has notifications disabled.
      if (options.toastSetting !== undefined && options.toastSetting !== 'Enabled') return FAILED
      return options.toast ?? { kind: 'ok', code: 0, stdout: 'shown' }
    },
  }
  return { runner, requests, values }
}

function toastRequests(requests: readonly ProcessRequest[]): ProcessRequest[] {
  return requests.filter((request) => request.args[0] !== 'add' && request.args[0] !== 'query')
}

function argumentAfter(request: ProcessRequest, flag: string): string | undefined {
  const index = request.args.indexOf(flag)
  return index === -1 ? undefined : request.args[index + 1]
}

describe('toast XML', () => {
  it('escapes the five XML metacharacters', () => {
    expect(escapeXml('<>&"\'')).toBe('&lt;&gt;&amp;&quot;&apos;')
  })

  it('builds a ToastGeneric document with a browser launch and escaped text', () => {
    const xml = buildToastXml({
      title: 'a & b <c> "d" \'e\'',
      body: '<script>alert(1)</script>',
      launch: 'http://127.0.0.1:3080/dnotify/click?t=x&y=1',
    })
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?><toast')).toBe(true)
    expect(xml).toContain('activationType="protocol"')
    expect(xml).toContain('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;')
    expect(xml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(xml).toContain('launch="http://127.0.0.1:3080/dnotify/click?t=x&amp;y=1"')
    expect(xml).not.toContain('<script>')
  })

  it('renders a toast with no activation for a non-clickable target', () => {
    const xml = buildToastXml({ title: 'title', body: 'body', launch: null })
    expect(xml).not.toContain('activationType')
    expect(xml).not.toContain('launch=')
  })

  it('renders the app logo and the system sound', () => {
    const xml = buildToastXml({
      title: 'title',
      body: 'body',
      launch: null,
      iconSrc: 'file:///D:/Program/dsh-desktop-notify/assets/deepseek-whale.png',
    })
    expect(xml).toContain(
      '<image placement="appLogoOverride" src="file:///D:/Program/dsh-desktop-notify/assets/deepseek-whale.png"/>',
    )
    expect(xml).toContain('<audio src="ms-winsoundevent:Notification.Default"/>')
    expect(xml).not.toContain('<actions>')
  })

  it('omits the image when the delivery has none', () => {
    const xml = buildToastXml({ title: 't', body: 'b', launch: null, iconSrc: null })
    expect(xml).not.toContain('<image')
    // The system sound is always requested: there is no silent mode.
    expect(xml).toContain('<audio')
  })

  it('accepts XML whitespace and rejects other controls and lone surrogates', () => {
    expect(hasInvalidXmlCharacter('中文 😀\n\t')).toBe(false)
    expect(hasInvalidXmlCharacter('\u0000')).toBe(true)
    expect(hasInvalidXmlCharacter('\u001b')).toBe(true)
    expect(hasInvalidXmlCharacter('\u007f')).toBe(true)
    expect(hasInvalidXmlCharacter('\u009f')).toBe(true)
    expect(hasInvalidXmlCharacter('\ud800')).toBe(true)
    expect(hasInvalidXmlCharacter('\ufffe')).toBe(true)
  })
})

describe('toast launch', () => {
  it('maps a loopback activation URL to the browser click landing page', () => {
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=ddn1.a.b')).toBe(
      'http://127.0.0.1:3080/dnotify/click?t=ddn1.a.b',
    )
    expect(toastLaunch('http://127.0.0.1/dnotify/activate?t=ddn1.a.b')).toBe(
      'http://127.0.0.1/dnotify/click?t=ddn1.a.b',
    )
  })

  it('refuses a custom-scheme launch instead of wrapping it', () => {
    expect(toastLaunch('dsh-notify:http://127.0.0.1:3080/dnotify/activate?t=ddn1.a.b')).toBeNull()
  })

  it('accepts the desktop shell entrance without a browser URL', () => {
    expect(toastLaunch('dsh://open')).toBe('dsh://open')
    expect(toastLaunch('dsh://open/')).toBeNull()
  })

  it('refuses anything that is not a loopback POST activation URL', () => {
    expect(toastLaunch('')).toBeNull()
    expect(toastLaunch('https://127.0.0.1:3080/dnotify/activate?t=x')).toBeNull()
    expect(toastLaunch('http://localhost:3080/dnotify/activate?t=x')).toBeNull()
    expect(toastLaunch('http://192.0.2.1:3080/dnotify/activate?t=x')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/click?t=x')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=x&y=1')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=ddn1%2Ea')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=ddn1.a b')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=x#frag')).toBeNull()
    expect(toastLaunch('http://user:pw@127.0.0.1:3080/dnotify/activate?t=x')).toBeNull()
    expect(toastLaunch('http://127.0.0.1:3080/dnotify/activate?t=bad\u0000token')).toBeNull()
  })

  it('refuses an oversized activation URL', () => {
    expect(toastLaunch(`http://127.0.0.1:3080/dnotify/activate?t=${'a'.repeat(2_100)}`)).toBeNull()
  })
})

describe('activation port', () => {
  it('reads the port the click handler will forward to', () => {
    expect(activationPort('http://127.0.0.1:3080/dnotify/activate?t=ddn1.a.b')).toBe(3080)
    expect(activationPort('http://127.0.0.1/dnotify/activate?t=ddn1.a.b')).toBe(80)
  })

  it('refuses a URL the click handler does not accept', () => {
    expect(activationPort('dsh://open')).toBeNull()
    expect(activationPort('https://127.0.0.1:3080/dnotify/activate?t=x')).toBeNull()
    expect(activationPort('http://127.0.0.1:3080/dnotify/click?t=x')).toBeNull()
    expect(activationPort('http://192.0.2.1:3080/dnotify/activate?t=x')).toBeNull()
    expect(activationPort('')).toBeNull()
  })
})

describe('toast tag', () => {
  it('keeps a delivery-format tag', () => {
    expect(toastTag('ddn:d_0123456789abcdef', 'd_0123456789abcdef')).toBe('ddn:d_0123456789abcdef')
  })

  it('falls back to the sanitized delivery id instead of arbitrary text', () => {
    expect(toastTag('bad tag', 'd_0123456789abcdef')).toBe('ddn:d_0123456789abcdef')
    expect(toastTag('', 'd_0123456789abcdef')).toBe('ddn:d_0123456789abcdef')
    expect(toastTag('bad tag', '')).toBe('')
  })
})

describe('registry plan', () => {
  const scriptPath = 'C:\\Program Files\\dsh\\assets\\notify-click.ps1'

  it('builds the fixed protocol command', () => {
    expect(protocolCommand(scriptPath)).toBe(
      `"${windowsPowerShellPath()}" -NoProfile -NonInteractive -WindowStyle Hidden ` +
        `-ExecutionPolicy Bypass -File "${scriptPath}" "%1"`,
    )
  })

  it('refuses a script path that could break the fixed command shape', () => {
    expect(protocolCommand('')).toBeNull()
    expect(protocolCommand('C:\\bad"path\\notify-click.ps1')).toBeNull()
    expect(protocolCommand('C:\\bad%path\\notify-click.ps1')).toBeNull()
  })

  it('writes the AUMID and protocol handler with fixed data', () => {
    const writes = registryWrites(scriptPath)
    expect(writes).not.toBeNull()
    const plan = writes ?? []
    expect(plan.map((write) => write.key)).toEqual([
      AUMID_KEY,
      SCHEME_KEY,
      SCHEME_KEY,
      SCHEME_KEY,
      COMMAND_KEY,
    ])
    expect(plan[0]).toEqual({
      key: AUMID_KEY,
      value: 'DisplayName',
      data: 'DeepSeek Harness',
    })
    expect(plan[1]).toEqual({ key: SCHEME_KEY, value: null, data: 'URL:dsh-notify Protocol' })
    expect(plan[2]).toEqual({ key: SCHEME_KEY, value: 'URL Protocol', data: '' })
    expect(plan[3]).toEqual({ key: SCHEME_KEY, value: 'Owner', data: 'yunaxis:dsh-desktop-notify' })
    expect(plan[4]?.data).toContain(`-File "${scriptPath}" "%1"`)
  })

  it('renders reg.exe arguments as an argument array, not a shell line', () => {
    expect(regAddArgs({ key: 'HKCU\\X', value: null, data: 'URL:dsh-notify Protocol' })).toEqual([
      'add',
      'HKCU\\X',
      '/ve',
      '/t',
      'REG_SZ',
      '/d',
      'URL:dsh-notify Protocol',
      '/f',
    ])
    expect(regAddArgs({ key: 'HKCU\\X', value: 'DisplayName', data: 'DeepSeek Harness' })).toEqual([
      'add',
      'HKCU\\X',
      '/v',
      'DisplayName',
      '/t',
      'REG_SZ',
      '/d',
      'DeepSeek Harness',
      '/f',
    ])
    expect(regQueryArgs('HKCU\\X', null)).toEqual(['query', 'HKCU\\X', '/ve'])
    expect(regQueryArgs('HKCU\\X', 'DisplayName')).toEqual([
      'query',
      'HKCU\\X',
      '/v',
      'DisplayName',
    ])
  })

  it('reads the value column from a real reg.exe table, including an empty value', () => {
    const stdout = ['', AUMID_KEY, '    DisplayName    REG_SZ    DeepSeek Harness', '', ''].join(
      '\r\n',
    )
    expect(parseRegQueryValue(stdout, 'DisplayName')).toBe('DeepSeek Harness')
    const empty = `\r\n${SCHEME_KEY}\r\n    URL Protocol    REG_SZ    \r\n\r\n`
    expect(parseRegQueryValue(empty, 'URL Protocol')).toBe('')
  })

  it('reads the default value without depending on the localized label', () => {
    const english = `\r\n${SCHEME_KEY}\r\n    (Default)    REG_SZ    URL:dsh-notify Protocol\r\n\r\n`
    const localized = `\r\n${SCHEME_KEY}\r\n    (默认)    REG_SZ    URL:dsh-notify Protocol\r\n\r\n`
    expect(parseRegQueryValue(english, null)).toBe('URL:dsh-notify Protocol')
    expect(parseRegQueryValue(localized, null)).toBe('URL:dsh-notify Protocol')
  })
})

describe('win32 toast backend', () => {
  it('reports unsupported on a non-Windows platform without starting a process', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'linux', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(false)
    await expect(backend.show(item())).resolves.toEqual({
      ok: false,
      reason: 'unsupported-platform',
    })
    expect(os.requests).toHaveLength(0)
    await backend.dispose()
  })

  it('registers AUMID and protocol once and answers a repeat probe without a process', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(true)
    const afterFirstProbe = os.requests.length
    expect(os.values.get(AUMID_KEY)?.get('DisplayName')).toBe('DeepSeek Harness')
    expect(os.values.get(SCHEME_KEY)?.get('(Default)')).toBe('URL:dsh-notify Protocol')
    expect(os.values.get(SCHEME_KEY)?.get('URL Protocol')).toBe('')
    expect(os.values.get(COMMAND_KEY)?.get('(Default)')).toContain('notify-click.ps1')
    expect(os.values.get(COMMAND_KEY)?.get('(Default)')).toContain('-ExecutionPolicy Bypass')
    await expect(backend.probe()).resolves.toBe(true)
    expect(os.requests).toHaveLength(afterFirstProbe)
    await backend.dispose()
  })

  it('runs the probe helper without sending toast XML', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(true)
    const probe = toastRequests(os.requests)[0]
    expect(probe?.args).toContain('-Probe')
    expect(probe?.stdin).toBeUndefined()
    await backend.dispose()
  })

  it('refuses a notification with no text at all', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item({ title: '', body: '  ' }))).resolves.toEqual({
      ok: false,
      reason: 'text-empty',
    })
    expect(os.requests).toHaveLength(0)
    await backend.dispose()
  })

  it('keeps showing when the click registration fails and reports the click path', async () => {
    const os = createFakeOs({ failProtocolAdds: true })
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(true)
    expect(backend.clickStatus?.()).toBe('failed')
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    await backend.dispose()
  })

  it('reports an unavailable identity when the AUMID write cannot be verified', async () => {
    const os = createFakeOs({ failAdds: true })
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(false)
    expect(backend.unavailable?.()).toBe('registration-failed')
    await backend.dispose()
  })

  it('treats a disabled notification setting as unavailable', async () => {
    const os = createFakeOs({ toastSetting: 'DisabledForApplication' })
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(false)
    expect(backend.unavailable?.()).toBe('notifications-disabled')
    await expect(backend.show(item())).resolves.toEqual({ ok: false, reason: 'toast-exit' })
    await backend.dispose()
  })

  it('returns false instead of throwing when the process boundary rejects', async () => {
    const runner: Win32ProcessRunner = {
      async run() {
        throw new Error('process boundary failed')
      },
    }
    const backend = createWin32ToastBackend({ platform: 'win32', processes: runner })
    await expect(backend.probe()).resolves.toBe(false)
    await backend.dispose()
  })

  it('returns false instead of throwing when the toast probe exits non-zero', async () => {
    const os = createFakeOs({ probe: FAILED })
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(false)
    await backend.dispose()
  })

  it('shows escaped text through stdin and uses the fixed PowerShell argument shape', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    const result = await backend.show(
      item({ title: 'a & b <c> "d" \'e\'', body: '<script>alert(1)</script>' }),
    )
    expect(result).toEqual({ ok: true })
    const show = toastRequests(os.requests)[0]
    expect(show).toBeDefined()
    const args = show?.args ?? []
    expect(args.slice(0, 7)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
    ])
    expect(show?.stdin).toContain('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;')
    expect(show?.stdin).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(show?.stdin).toContain(
      'launch="http://127.0.0.1:3080/dnotify/click?t=ddn1.payload.signature"',
    )
    expect(argumentAfter(show as ProcessRequest, '-Tag')).toBe('ddn:d_0123456789abcdef')
    await backend.dispose()
  })

  it('caps concurrent helpers and reports an overloaded show', async () => {
    const os = createFakeOs()
    let running = 0
    let peak = 0
    const gated: Win32ProcessRunner = {
      async run(request, signal) {
        if (request.args[0] === 'add' || request.args[0] === 'query') {
          return os.runner.run(request, signal)
        }
        running += 1
        peak = Math.max(peak, running)
        await new Promise((resolve) => {
          setTimeout(resolve, 5)
        })
        running -= 1
        return { kind: 'ok', code: 0, stdout: 'shown' }
      },
    }
    const backend = createWin32ToastBackend({ platform: 'win32', processes: gated })
    const results = await Promise.all(Array.from({ length: 12 }, () => backend.show(item())))
    expect(peak).toBeLessThanOrEqual(3)
    expect(results.filter((result) => result.ok)).toHaveLength(11)
    expect(results.filter((result) => result.reason === 'toast-overloaded')).toHaveLength(1)
    await backend.dispose()
  })

  it('does not retry a failed click registration on every show', async () => {
    const os = createFakeOs({ failProtocolAdds: true })
    let clock = NOW
    const backend = createWin32ToastBackend({
      platform: 'win32',
      processes: os.runner,
      now: () => clock,
    })
    await expect(backend.probe()).resolves.toBe(true)
    expect(backend.clickStatus?.()).toBe('failed')
    const adds = (): number => os.requests.filter((request) => request.args[0] === 'add').length
    expect(adds()).toBe(2)
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(adds()).toBe(2)
    // After the window, one show may try again (and fail again), in the
    // background, while the toast is still shown.
    clock += 31_000
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    const deadline = Date.now() + 1_000
    while (adds() === 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(adds()).toBe(3)
    await backend.dispose()
  })

  it('does not overwrite a protocol key owned by another program', async () => {
    const os = createFakeOs()
    os.values.set(SCHEME_KEY, new Map([['Owner', 'another-app']]))
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.probe()).resolves.toBe(true)
    expect(backend.clickStatus?.()).toBe('failed')
    expect(os.values.get(SCHEME_KEY)?.get('Owner')).toBe('another-app')
    await backend.dispose()
  })

  it('unregisters only a protocol key it owns', async () => {
    const os = createFakeOs()
    os.values.set(SCHEME_KEY, new Map([['Owner', 'another-app']]))
    const foreign = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(foreign.unregister()).resolves.toBe(false)
    expect(os.values.has(SCHEME_KEY)).toBe(true)
    await foreign.dispose()

    const own = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: own.runner })
    await expect(backend.probe()).resolves.toBe(true)
    await expect(backend.unregister()).resolves.toBe(true)
    expect(own.values.has(SCHEME_KEY)).toBe(false)
    await backend.dispose()
  })

  it('stops an in-flight toast before clearing the history', async () => {
    const os = createFakeOs()
    const order: string[] = []
    let toastCalls = 0
    let secondStarted: () => void = () => undefined
    const started = new Promise<void>((resolve) => {
      secondStarted = resolve
    })
    const runner: Win32ProcessRunner = {
      run(request, signal) {
        if (request.args[0] === 'add' || request.args[0] === 'query') {
          return os.runner.run(request, signal)
        }
        if (request.args.includes('-Clear')) {
          order.push('clear')
          return Promise.resolve({ kind: 'ok', code: 0, stdout: 'cleared' })
        }
        toastCalls += 1
        if (toastCalls === 1) return Promise.resolve({ kind: 'ok', code: 0, stdout: 'shown' })
        order.push('second-start')
        secondStarted()
        return new Promise<ProcessOutcome>((resolve) => {
          const aborted = (): void => {
            order.push('second-aborted')
            resolve({ kind: 'cancelled', code: null, stdout: '' })
          }
          if (signal.aborted) aborted()
          else signal.addEventListener('abort', aborted, { once: true })
        })
      },
    }
    const backend = createWin32ToastBackend({ platform: 'win32', processes: runner })
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    const second = backend.show(item())
    await started
    await expect(backend.clearHistory?.()).resolves.toBe(true)
    await expect(second).resolves.toEqual({ ok: false, reason: 'toast-cancelled' })
    expect(order).toEqual(['second-start', 'second-aborted', 'clear'])
    await backend.dispose()
  })

  it('clears the toast history only after a toast of this process', async () => {
    // The no-toast case is checked on its own backend: clearing stops shows,
    // because the host only clears while it is shutting down.
    const empty = createFakeOs()
    const idle = createWin32ToastBackend({ platform: 'win32', processes: empty.runner })
    await expect(idle.clearHistory?.()).resolves.toBe(true)
    expect(toastRequests(empty.requests)).toHaveLength(0)
    await idle.dispose()

    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    await expect(backend.clearHistory?.()).resolves.toBe(true)
    const clear = toastRequests(os.requests).find((request) => request.args.includes('-Clear'))
    expect(clear).toBeDefined()
    expect(clear?.args).toContain('-Aumid')
    expect(clear?.stdin).toBeUndefined()
    // The call is terminal: a late show is refused instead of landing after it.
    await expect(backend.show(item())).resolves.toMatchObject({ ok: false, reason: 'disposed' })
    await backend.dispose()
  })

  it('passes the same tag twice so the platform can replace one toast', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    await expect(backend.show(item({ body: '第二条正文' }))).resolves.toEqual({ ok: true })
    const tags = toastRequests(os.requests).map((request) => argumentAfter(request, '-Tag'))
    expect(tags).toEqual(['ddn:d_0123456789abcdef', 'ddn:d_0123456789abcdef'])
    await backend.dispose()
  })

  it('refuses a control character before any process starts', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item({ title: 'bad\u0000title' }))).resolves.toEqual({
      ok: false,
      reason: 'text-invalid',
    })
    expect(os.requests).toHaveLength(0)
    await backend.dispose()
  })

  it('refuses a non-loopback activation URL before any process starts', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(
      backend.show(item({ activationUrl: 'http://192.0.2.1:3080/dnotify/activate?t=x' })),
    ).resolves.toEqual({ ok: false, reason: 'activation-url-invalid' })
    expect(os.requests).toHaveLength(0)
    await backend.dispose()
  })

  it('maps a timed-out helper to a safe failure reason', async () => {
    const os = createFakeOs({ toast: { kind: 'timeout', code: null, stdout: '' } })
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item())).resolves.toEqual({ ok: false, reason: 'toast-timeout' })
    await backend.dispose()
  })

  it('removes its helper script on dispose and refuses later shows', async () => {
    const os = createFakeOs()
    const backend = createWin32ToastBackend({ platform: 'win32', processes: os.runner })
    await expect(backend.show(item())).resolves.toEqual({ ok: true })
    const show = toastRequests(os.requests)[0]
    const scriptPath = show === undefined ? undefined : argumentAfter(show, '-File')
    expect(scriptPath).toBeDefined()
    expect(existsSync(scriptPath ?? '')).toBe(true)
    await backend.dispose()
    await backend.dispose()
    expect(existsSync(scriptPath ?? '')).toBe(false)
    await expect(backend.show(item())).resolves.toEqual({ ok: false, reason: 'disposed' })
  })

  it('records the loopback port for the protocol forwarder', async () => {
    const os = createFakeOs()
    const directory = await mkdtemp(join(tmpdir(), 'ddn-port-'))
    const portFile = join(directory, 'activate-port')
    const backend = createWin32ToastBackend({
      platform: 'win32',
      processes: os.runner,
      portFile,
    })
    try {
      await expect(backend.show(item())).resolves.toEqual({ ok: true })
      await vi.waitFor(async () => {
        expect(await readFile(portFile, 'utf8')).toBe('3080\n')
      })
    } finally {
      await backend.dispose()
    }
  })
})

const POWERSHELL =
  process.env.SystemRoot === undefined
    ? 'powershell.exe'
    : join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

const FORWARDER_SCRIPT = fileURLToPath(new URL('../../assets/notify-click.ps1', import.meta.url))
/** Isolate the forwarder from a usable profile in the test environment. */
const FORWARDER_PROFILE = mkdtempSync(join(tmpdir(), 'ddn-forwarder-'))

interface StubRequest {
  readonly method: string
  readonly url: string
  readonly body: string
}

interface StubServer {
  readonly server: Server
  readonly port: number
  readonly requests: StubRequest[]
}

async function startStub(status = 200): Promise<StubServer> {
  const requests: StubRequest[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    request.on('end', () => {
      requests.push({ method: request.method ?? '', url: request.url ?? '', body })
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(status === 200 ? '{"plan":"delivered"}' : '{"type":"internal"}')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no stub port')
  return { server, port: (address as AddressInfo).port, requests }
}

async function closeStub(stub: StubServer): Promise<void> {
  await new Promise<void>((resolveClose) => {
    stub.server.close(() => resolveClose())
    stub.server.closeAllConnections()
  })
}

interface ForwarderResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

function runForwarder(
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
): Promise<ForwarderResult> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(
      POWERSHELL,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        FORWARDER_SCRIPT,
        ...args,
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          DSH_DDN_ACTIVATE_BASE: '',
          LOCALAPPDATA: FORWARDER_PROFILE,
          ...env,
        },
      },
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', rejectRun)
    child.on('close', (code) => resolveRun({ code, stdout, stderr }))
  })
}

describe.skipIf(process.platform !== 'win32')('notify-click.ps1', () => {
  it('forwards a dsh-notify URI as one loopback POST without printing the token', async () => {
    const stub = await startStub()
    try {
      const token = 'ddn1.payload.signature'
      const uri = `dsh-notify:http://127.0.0.1:${stub.port}/dnotify/activate?t=${token}`
      const result = await runForwarder([uri])
      expect(result.code).toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toBe('')
      expect(stub.requests).toHaveLength(1)
      expect(stub.requests[0]).toMatchObject({
        method: 'POST',
        url: `/dnotify/activate?t=${token}`,
      })
      expect(result.stderr).not.toContain(token)
    } finally {
      await closeStub(stub)
    }
  }, 15_000)

  it('reports a failed POST without printing the token', async () => {
    const stub = await startStub(500)
    try {
      const token = 'ddn1.payload.signature'
      const uri = `dsh-notify:http://127.0.0.1:${stub.port}/dnotify/activate?t=${token}`
      const result = await runForwarder([uri])
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('request-failed')
      expect(result.stderr).not.toContain(token)
      expect(stub.requests).toHaveLength(1)
    } finally {
      await closeStub(stub)
    }
  }, 15_000)

  it('rejects a non-dsh-notify scheme and a non-loopback host', async () => {
    const schemeResult = await runForwarder(['http://127.0.0.1:3999/dnotify/activate?t=x'])
    expect(schemeResult.code).toBe(1)
    expect(schemeResult.stderr).toContain('scheme')
    expect(schemeResult.stderr).not.toContain('t=x')
    const hostResult = await runForwarder(['dsh-notify:http://192.0.2.1:3999/dnotify/activate?t=x'])
    expect(hostResult.code).toBe(1)
    expect(hostResult.stderr).toContain('target-host')
  }, 15_000)

  it('rejects a token outside the allowed charset without making a request', async () => {
    const result = await runForwarder([
      'dsh-notify:http://127.0.0.1:3999/dnotify/activate?t=ddn1!.signature',
    ])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('target-token')
    expect(result.stderr).not.toContain('ddn1!')
  }, 15_000)

  it('posts to the environment-provided loopback origin when set', async () => {
    const origin = await startStub()
    const override = await startStub()
    try {
      const uri = `dsh-notify:http://127.0.0.1:${origin.port}/dnotify/activate?t=ddn1.a.b`
      const result = await runForwarder([uri], {
        DSH_DDN_ACTIVATE_BASE: `http://127.0.0.1:${override.port}`,
      })
      expect(result.code).toBe(0)
      expect(origin.requests).toHaveLength(0)
      expect(override.requests).toHaveLength(1)
      expect(override.requests[0]?.url).toBe('/dnotify/activate?t=ddn1.a.b')
    } finally {
      await closeStub(origin)
      await closeStub(override)
    }
  }, 15_000)

  it('refuses a URI port that disagrees with the recorded one', async () => {
    const stub = await startStub()
    const profile = mkdtempSync(join(tmpdir(), 'ddn-forwarder-'))
    mkdirSync(join(profile, 'dsh-desktop-notify'))
    writeFileSync(join(profile, 'dsh-desktop-notify', 'activate-port'), '1\n')
    try {
      const uri = `dsh-notify:http://127.0.0.1:${stub.port}/dnotify/activate?t=ddn1.a.b`
      const result = await runForwarder([uri], { LOCALAPPDATA: profile })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('target-port-mismatch')
      expect(stub.requests).toHaveLength(0)
    } finally {
      await closeStub(stub)
    }
  }, 15_000)

  it('accepts a URI port that matches the recorded one', async () => {
    const stub = await startStub()
    const profile = mkdtempSync(join(tmpdir(), 'ddn-forwarder-'))
    mkdirSync(join(profile, 'dsh-desktop-notify'))
    writeFileSync(join(profile, 'dsh-desktop-notify', 'activate-port'), `${stub.port}\n`)
    try {
      const uri = `dsh-notify:http://127.0.0.1:${stub.port}/dnotify/activate?t=ddn1.a.b`
      const result = await runForwarder([uri], { LOCALAPPDATA: profile })
      expect(result.code).toBe(0)
      expect(stub.requests).toHaveLength(1)
    } finally {
      await closeStub(stub)
    }
  }, 15_000)
})
