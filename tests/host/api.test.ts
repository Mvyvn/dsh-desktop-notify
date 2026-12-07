// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { NotificationIntent } from '../../src/domain/notification.ts'
import { createNotifyApi } from '../../src/host/api.ts'
import type { PluginConfig } from '../../src/host/config.ts'
import type { Notifier, NotifyOptions, NotifyOutcome } from '../../src/host/notifier.ts'
import { NOTIFY_API_VERSION } from '../../src/shared/api.ts'
import { normalizeKindSettings } from '../../src/shared/kinds.ts'

const NOW = 1_767_225_600_000

interface Call {
  readonly intent: NotificationIntent
  readonly options: NotifyOptions | undefined
}

function setup(apiEnabled = true) {
  const calls: Call[] = []
  let next: NotifyOutcome = { lane: 'browser', delivered: true, queued: true }
  let now = NOW
  const enqueue = vi.fn((intent: NotificationIntent, options?: NotifyOptions): NotifyOutcome => {
    calls.push({ intent, options })
    return next
  })
  const notifier: Notifier = {
    notify: vi.fn(async () => ({ lane: 'silent', delivered: false })),
    enqueue,
  }
  const config: PluginConfig = {
    browser: true,
    silence: 'session',
    native: true,
    debug: false,
    api: apiEnabled,
    kindSettings: normalizeKindSettings(undefined),
  }
  const api = createNotifyApi({ config, notifier, now: () => now })
  return {
    api,
    calls,
    enqueue,
    setOutcome: (outcome: NotifyOutcome) => {
      next = outcome
    },
    advance: (ms: number) => {
      now += ms
    },
  }
}

describe('desktopNotify service', () => {
  it('exposes a stable version, capabilities, and a null LED plane', () => {
    const test = setup()
    expect(test.api.apiVersion).toBe(NOTIFY_API_VERSION)
    expect(test.api.capabilities).toContain('click.session')
    expect(test.api.capabilities).not.toContain('led.serial')
    expect(test.api.led).toBeNull()
  })

  it('normalizes the payload and forwards one external intent', () => {
    const test = setup()
    const result = test.api.notify({
      title: '  Build   done ',
      message: ' all  green ',
      sessionId: [{ id: 'session-a' }, 'session-b'],
      click: { type: 'session', sessionId: 'session-a' },
    })
    expect(result).toMatchObject({ ok: true, queued: true, silenced: false, reason: '' })
    expect(test.calls).toHaveLength(1)
    expect(test.calls[0]?.intent).toMatchObject({
      kind: 'external',
      title: 'Build done',
      body: 'all green',
      target: { kind: 'session', sessionId: 'session-a' },
      sessionIds: ['session-a', 'session-b'],
    })
    expect(test.calls[0]?.options).toEqual({ skipKindSetting: true, silence: 'session' })
  })

  it('rejects an empty title without touching the notifier', () => {
    const test = setup()
    const result = test.api.notify({ title: '   ', message: 'x' })
    expect(result).toMatchObject({ ok: false, queued: false, reason: 'invalid-payload' })
    expect(test.enqueue).not.toHaveBeenCalled()
  })

  it('maps malformed clicks to none and honors the legacy url only when click is absent', () => {
    const test = setup()
    test.api.push({ title: 'a', click: { type: 'page', page: 'unknown' } })
    test.api.push({ title: 'b', click: { type: 'page', page: 'settings-plugins' } })
    test.api.push({ title: 'c', click: { type: 'url', url: 'javascript:alert(1)' } })
    test.api.push({ title: 'd', url: 'https://example.com/doc' })
    test.api.push({ title: 'e', click: null, url: 'https://example.com/other' })
    test.api.push({ title: 'f', click: { type: 'none' }, url: 'https://example.com/ignored' })
    test.api.push({ title: 'g', url: 'javascript:alert(1)' })
    expect(test.calls.map((call) => call.intent.target)).toEqual([
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'url', url: 'https://example.com/doc' },
      { kind: 'url', url: 'https://example.com/other' },
      { kind: 'none' },
      { kind: 'none' },
    ])
  })

  it('keeps the service readable but refuses pushes when the API switch is off', () => {
    const test = setup(false)
    expect(test.api.capabilities.length).toBeGreaterThan(0)
    expect(test.api.push({ title: 'x' })).toBe(false)
    expect(test.api.notify({ title: 'x' })).toMatchObject({
      ok: true,
      queued: false,
      silenced: false,
      reason: 'api-disabled',
    })
    expect(test.enqueue).not.toHaveBeenCalled()
  })

  it('reports a silenced result with the stable public reason', () => {
    const test = setup()
    test.setOutcome({ lane: 'silent', delivered: false, queued: false, reason: 'watching-session' })
    expect(test.api.notify({ title: 'x' })).toMatchObject({
      ok: true,
      queued: false,
      silenced: true,
      reason: 'silenced',
    })
  })

  it('accepts a native intent queued in the background', () => {
    const test = setup()
    test.setOutcome({ lane: 'native', delivered: false, queued: true })
    expect(test.api.push({ title: 'x' })).toBe(true)
  })

  it('deduplicates identical pushes inside the v2 window and bypasses it with pushAlways', () => {
    const test = setup()
    const item = { title: 'same', message: 'body' }
    expect(test.api.push(item)).toBe(true)
    expect(test.api.push(item)).toBe(false)
    expect(test.api.notify(item).reason).toBe('duplicate')
    expect(test.api.pushAlways(item)).toBe(true)
    expect(test.api.pushAlways(item)).toBe(true)
    test.advance(1500)
    expect(test.api.push(item)).toBe(true)
    expect(test.enqueue).toHaveBeenCalledTimes(4)
  })

  it('echoes the declared version and flags only a higher major', () => {
    const test = setup()
    expect(test.api.notify({ title: 'x' })).toMatchObject({
      apiVersion: NOTIFY_API_VERSION,
      unsupportedVersion: false,
    })
    expect(test.api.notify({ title: 'x', v: '1.0.0' })).toMatchObject({
      apiVersion: '1.0.0',
      unsupportedVersion: false,
    })
    expect(test.api.notify({ title: 'x', apiVersion: '2.0.0' })).toMatchObject({
      apiVersion: '2.0.0',
      unsupportedVersion: true,
    })
  })

  it('truncates a long session list, rejects an overlong id, and catches notifier exceptions', () => {
    const test = setup()
    const truncated = test.api.notify({
      title: 'x',
      sessionId: Array.from({ length: 17 }, (_, index) => `s-${String(index)}`),
    })
    expect(truncated.ok).toBe(true)
    expect(test.calls[0]?.intent.sessionIds).toHaveLength(16)
    expect(test.api.notify({ title: 'x', sessionId: 's'.repeat(201) })).toMatchObject({
      ok: false,
      reason: 'invalid-payload',
    })
    test.enqueue.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(test.api.notify({ title: 'x' })).toMatchObject({ ok: false, reason: 'internal' })
  })

  it('stops walking a huge session array once the visit budget is spent', () => {
    const test = setup()
    let reads = 0
    const sparse = new Proxy(new Array<unknown>(1_000_000), {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^[0-9]+$/.test(property)) reads += 1
        return Reflect.get(target, property, receiver)
      },
    })
    expect(test.api.push({ title: 'x', sessionId: sparse })).toBe(true)
    expect(reads).toBeLessThan(100)
  })

  it('uses never silence for pushAlways', () => {
    const test = setup()
    test.api.pushAlways({ title: 'x' })
    expect(test.calls[0]?.options).toEqual({ skipKindSetting: true, silence: 'never' })
    expect(test.api.pushAlways({ title: 'x' })).toBe(true)
  })

  it('does not let a failed attempt occupy the duplicate window', () => {
    const test = setup()
    test.setOutcome({ lane: 'browser', delivered: false, queued: false, reason: 'page-gone' })
    expect(test.api.push({ title: 'retry' })).toBe(false)
    test.setOutcome({ lane: 'browser', delivered: true, queued: true })
    expect(test.api.push({ title: 'retry' })).toBe(true)
    expect(test.enqueue).toHaveBeenCalledTimes(2)
  })

  it('maps unknown notifier text to the generic dropped reason', () => {
    const test = setup()
    test.setOutcome({
      lane: 'native',
      delivered: false,
      queued: false,
      reason: 'registration-failed',
    })
    expect(test.api.notify({ title: 'native' })).toMatchObject({
      ok: true,
      queued: false,
      reason: 'dropped',
    })
  })

  it('freezes the capability list and truncates an oversized declared version', () => {
    const test = setup()
    expect(Object.isFrozen(test.api.capabilities)).toBe(true)
    expect(test.api.notify({ title: 'x', v: `1.2.3-${'x'.repeat(80)}` })).toMatchObject({
      apiVersion: `1.2.3-${'x'.repeat(26)}`,
      unsupportedVersion: false,
    })
  })

  it('ignores a session value nested beyond the accepted depth', () => {
    const test = setup()
    let nested: unknown = 'session-a'
    for (let index = 0; index < 6; index += 1) nested = [nested]
    expect(test.api.notify({ title: 'x', sessionId: nested })).toMatchObject({ ok: true })
    expect(test.calls[0]?.intent.sessionIds).toEqual([])
  })

  it('accepts the plugins page click target', () => {
    const test = setup()
    expect(test.api.push({ title: 'page', click: { type: 'page', page: 'plugins' } })).toBe(true)
    expect(test.calls[0]?.intent.target).toEqual({ kind: 'page', page: 'plugins' })
  })

  it('applies the API switch to pushAlways too', () => {
    const test = setup(false)
    expect(test.api.pushAlways({ title: 'x' })).toBe(false)
    expect(test.enqueue).not.toHaveBeenCalled()
  })

  it('reports unloaded after the composition closes the service', () => {
    const test = setup()
    test.api.close()
    expect(test.api.push({ title: 'x' })).toBe(false)
    expect(test.api.notify({ title: 'x' })).toMatchObject({
      ok: false,
      queued: false,
      reason: 'unloaded',
    })
    expect(test.enqueue).not.toHaveBeenCalled()
  })

  it('turns a throwing config getter into an internal result', () => {
    const config = {
      get api(): boolean {
        throw new Error('config unavailable')
      },
      browser: true,
      silence: 'session',
      native: true,
      debug: false,
      kindSettings: normalizeKindSettings(undefined),
    } as PluginConfig
    const api = createNotifyApi({
      config,
      notifier: {
        notify: vi.fn(async () => ({ lane: 'silent', delivered: false })),
        enqueue: vi.fn(() => ({ lane: 'browser', delivered: true, queued: true })),
      },
      now: () => NOW,
    })
    expect(api.notify({ title: 'x' })).toMatchObject({ ok: false, reason: 'internal' })
  })
})
