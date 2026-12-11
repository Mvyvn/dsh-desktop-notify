// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { NotificationIntent } from '../../src/domain/notification.ts'
import type { PluginConfig } from '../../src/host/config.ts'
import type { LoggerLike } from '../../src/host/dsh.ts'
import { EntryUrlCapture } from '../../src/host/entry-url.ts'
import { Metrics } from '../../src/host/metrics.ts'
import type { NotificationBackend } from '../../src/host/native/backend.ts'
import { createNotifier, type NativePort } from '../../src/host/notifier.ts'
import { PageRegistry } from '../../src/host/page-registry.ts'
import type { SseHub } from '../../src/host/sse-channel.ts'
import { createTokenService } from '../../src/host/token.ts'
import { LIMITS, type Runtime } from '../../src/shared/contract.ts'
import { makePageId } from '../../src/shared/ids.ts'
import { normalizeKindSettings } from '../../src/shared/kinds.ts'

const NOW = 1_767_225_600_000
const ORIGIN = 'http://127.0.0.1:3080'
const pageId = makePageId(() => 0x12 / 256)

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const config: PluginConfig = {
  browser: true,
  silence: 'session',
  native: true,
  debug: false,
  kindSettings: normalizeKindSettings(undefined),
}
const intent: NotificationIntent = {
  kind: 'turn-end',
  target: { kind: 'session', sessionId: 'session-a' },
  title: '回复已完成',
  body: '会话 的本轮回复已完成。',
}

function setup(
  runtime: Runtime = 'web',
  overrides: Partial<PluginConfig> = {},
  iconPath: string | null = null,
  log: LoggerLike = logger,
) {
  let current = runtime
  let nowMs = NOW
  const registry = new PageRegistry({ now: () => nowMs })
  const hub = { send: vi.fn(() => true) } as unknown as SseHub & { send: ReturnType<typeof vi.fn> }
  const backend = {
    kind: 'win32-toast',
    probe: vi.fn(async () => true),
    show: vi.fn(async () => ({ ok: true as const })),
    dispose: vi.fn(async () => undefined),
  } as unknown as NotificationBackend & { show: ReturnType<typeof vi.fn> }
  const native: NativePort = { backend, ensureAvailable: async () => true }
  const token = createTokenService({
    secret: new Uint8Array(32).fill(9),
    audience: ORIGIN,
    now: () => NOW,
    random: (bytes) => new Uint8Array(bytes).fill(2),
  })
  const entry = new EntryUrlCapture(() => ORIGIN)
  const metrics = new Metrics()
  const notifier = createNotifier({
    registry,
    hub,
    token,
    entry,
    metrics,
    native,
    config: { ...config, ...overrides },
    now: () => nowMs,
    log,
    runtime: () => current,
    origin: () => ORIGIN,
    iconPath,
  })
  return {
    registry,
    hub,
    backend,
    token,
    metrics,
    notifier,
    setRuntime: (next: Runtime) => {
      current = next
    },
    advance: (ms: number) => {
      nowMs += ms
    },
  }
}

function attach(registry: PageRegistry, sessionId: string | null, focused = true): void {
  registry.attach(pageId)
  registry.report(pageId, {
    seq: 1,
    focused,
    visibility: 'visible',
    sessionId,
    path: '/',
    runtime: 'web',
  })
}

describe('createNotifier', () => {
  it('uses the native lane when no page is attached', async () => {
    const test = setup()
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: true })
    expect(test.hub.send).not.toHaveBeenCalled()
    expect(test.backend.show).toHaveBeenCalledTimes(1)
    const item = test.backend.show.mock.calls[0]?.[0] as {
      activationUrl: string
      tag: string
      targetKind: string
    }
    expect(item.activationUrl).toBe(
      `${ORIGIN}/dnotify/activate?t=${encodeURIComponent(test.token.issue(intent.target))}`,
    )
    expect(item.tag).toMatch(/^ddn:d_[0-9a-f]{16}$/)
    expect(item.targetKind).toBe('session')
    expect(test.metrics.snapshot()).toMatchObject({ deliveries: 1, native: 1, browser: 0 })
  })

  it('forwards the logo path to the native backend', async () => {
    const test = setup('web', {}, '/assets/deepseek-whale.png')
    await test.notifier.notify(intent)
    const item = test.backend.show.mock.calls[0]?.[0] as { iconPath: string | null }
    expect(item.iconPath).toBe('/assets/deepseek-whale.png')
  })

  it('uses the browser lane when a page is watching another session', async () => {
    const test = setup()
    attach(test.registry, 'session-b')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'browser', delivered: true })
    expect(test.backend.show).not.toHaveBeenCalled()
    const delivery = test.hub.send.mock.calls[0]?.[1] as { target: unknown; title: string }
    expect(delivery.target).toEqual(intent.target)
    expect(delivery.title).toBe(intent.title)
    expect(test.metrics.snapshot()).toMatchObject({ deliveries: 1, browser: 1, native: 0 })
  })

  it('silences the session the user is watching', async () => {
    const test = setup()
    attach(test.registry, 'session-a')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'silent', delivered: false, reason: 'watching-session' })
    expect(test.hub.send).not.toHaveBeenCalled()
    expect(test.backend.show).not.toHaveBeenCalled()
    expect(test.metrics.snapshot().deliveries).toBe(0)
  })

  it('uses the browser lane on desktop when a page is attached', async () => {
    const test = setup('desktop')
    attach(test.registry, 'session-b')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'browser', delivered: true })
    expect(test.backend.show).not.toHaveBeenCalled()
    expect(test.hub.send).toHaveBeenCalledTimes(1)
  })

  it('does not issue a native activation for a non-clickable target', async () => {
    const test = setup()
    await test.notifier.notify({ ...intent, target: { kind: 'none' } })
    const item = test.backend.show.mock.calls[0]?.[0] as { activationUrl: string | null }
    expect(item.activationUrl).toBeNull()
  })

  it('uses dsh://open for a Windows toast on desktop without a page', async () => {
    const test = setup('desktop')
    await test.notifier.notify(intent)
    expect(test.backend.show).toHaveBeenCalledTimes(1)
    const item = test.backend.show.mock.calls[0]?.[0] as { activationUrl: string }
    expect(item.activationUrl).toBe('dsh://open')
  })

  it('shows without a launch when the desktop entrance is missing', async () => {
    const test = setup('desktop')
    ;(test.backend as NotificationBackend & { launchStatus: () => 'unavailable' }).launchStatus =
      () => 'unavailable'
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: true })
    const item = test.backend.show.mock.calls[0]?.[0] as { activationUrl: string | null }
    expect(item.activationUrl).toBeNull()
  })

  it('drops a failed browser write instead of falling back to native', async () => {
    const test = setup()
    attach(test.registry, 'session-b')
    test.hub.send.mockReturnValue(false)
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'browser', delivered: false, reason: 'page-gone' })
    expect(test.backend.show).not.toHaveBeenCalled()
    expect(test.metrics.snapshot().dropped).toBe(1)
  })

  it('reports a native failure without throwing', async () => {
    const test = setup()
    test.backend.show.mockResolvedValue({ ok: false, reason: 'registration-failed' })
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: false, reason: 'registration-failed' })
    expect(test.metrics.snapshot().dropped).toBe(1)
  })

  it('honors a disabled notification kind before choosing a lane', async () => {
    const test = setup('web', {
      kindSettings: normalizeKindSettings([{ kind: 'turn-end', enabled: false }]),
    })
    attach(test.registry, 'session-b')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'silent', delivered: false, reason: 'kind-disabled' })
    expect(test.hub.send).not.toHaveBeenCalled()
    expect(test.backend.show).not.toHaveBeenCalled()
    expect(test.metrics.snapshot().dropped).toBe(0)
  })

  it('uses the kind silence even when the global default would silence', async () => {
    const test = setup('web', {
      silence: 'session',
      kindSettings: normalizeKindSettings([{ kind: 'turn-end', silence: 'never' }]),
    })
    attach(test.registry, 'session-a')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'browser', delivered: true })
    expect(test.hub.send).toHaveBeenCalledTimes(1)
  })

  it('uses the native lane when browser notifications are disabled', async () => {
    const test = setup('web', { browser: false })
    attach(test.registry, 'session-b')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: true })
    expect(test.hub.send).not.toHaveBeenCalled()
    expect(test.backend.show).toHaveBeenCalledTimes(1)
  })

  it('drops when both browser and native channels are disabled', async () => {
    const test = setup('web', { browser: false, native: false })
    attach(test.registry, 'session-b')
    const outcome = await test.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: false, reason: 'native-disabled' })
    expect(test.hub.send).not.toHaveBeenCalled()
    expect(test.backend.show).not.toHaveBeenCalled()
  })

  it('honors the native toggle', async () => {
    const disabled = setup('web', { native: false })
    const outcome = await disabled.notifier.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: false, reason: 'native-disabled' })
    expect(disabled.backend.show).not.toHaveBeenCalled()
    expect(disabled.metrics.snapshot().dropped).toBe(1)
  })

  it('drops when no native backend is installed', async () => {
    const test = setup()
    const noBackend = createNotifier({
      registry: test.registry,
      hub: test.hub,
      token: test.token,
      entry: new EntryUrlCapture(() => ORIGIN),
      metrics: test.metrics,
      native: { backend: null, ensureAvailable: async () => true },
      config,
      now: () => NOW,
      log: logger,
      runtime: () => 'web',
      origin: () => ORIGIN,
    })
    expect(await noBackend.notify(intent)).toEqual({
      lane: 'native',
      delivered: false,
      reason: 'backend-missing',
    })
  })

  it('drops when the native probe never becomes available', async () => {
    const test = setup()
    const offline = createNotifier({
      registry: test.registry,
      hub: test.hub,
      token: test.token,
      entry: new EntryUrlCapture(() => ORIGIN),
      metrics: test.metrics,
      native: { backend: test.backend, ensureAvailable: async () => false },
      config,
      now: () => NOW,
      log: logger,
      runtime: () => 'web',
      origin: () => ORIGIN,
    })
    const outcome = await offline.notify(intent)
    expect(outcome).toEqual({ lane: 'native', delivered: false, reason: 'unavailable' })
    expect(test.backend.show).not.toHaveBeenCalled()
  })

  it('enqueues a browser intent synchronously', () => {
    const test = setup()
    attach(test.registry, 'session-b')
    expect(test.notifier.enqueue(intent)).toEqual({
      lane: 'browser',
      delivered: true,
      queued: true,
    })
    expect(test.hub.send).toHaveBeenCalledTimes(1)
  })

  it('accepts a native intent and shows it after the call returns', async () => {
    const test = setup()
    expect(test.notifier.enqueue(intent)).toEqual({
      lane: 'native',
      delivered: false,
      queued: true,
    })
    await vi.waitFor(() => expect(test.backend.show).toHaveBeenCalledTimes(1))
  })

  it('honors a call-level silence override', () => {
    const test = setup()
    attach(test.registry, 'session-a')
    expect(test.notifier.enqueue(intent, { silence: 'never', skipKindSetting: true })).toEqual({
      lane: 'browser',
      delivered: true,
      queued: true,
    })
  })

  it('silences when any supplied session matches the focused page', () => {
    const test = setup()
    attach(test.registry, 'session-b')
    expect(test.notifier.enqueue({ ...intent, sessionIds: ['session-a', 'session-b'] })).toEqual({
      lane: 'silent',
      delivered: false,
      queued: false,
      reason: 'watching-session',
    })
  })

  it('refuses an external intent that did not use the public API path', async () => {
    const test = setup()
    expect(await test.notifier.notify({ ...intent, kind: 'external' })).toEqual({
      lane: 'silent',
      delivered: false,
      reason: 'kind-disabled',
    })
  })

  it('records why an idle page fell back to native', async () => {
    const info = vi.fn()
    const test = setup('web', {}, null, {
      debug: vi.fn(),
      info,
      warn: vi.fn(),
      error: vi.fn(),
    })
    attach(test.registry, 'session-b')
    test.advance(LIMITS.pageIdleMs + 1)
    expect(await test.notifier.notify(intent)).toEqual({ lane: 'native', delivered: true })
    // The channel switch is invisible to the user, so the reason has to be
    // readable in the ordinary (info-level) log.
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ lane: 'page-idle', kind: 'turn-end' }),
      'delivery.native',
    )
  })
})
