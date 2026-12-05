// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClientContext } from '../../src/client/dsh-ctx.ts'
import {
  installPermissionPrompt,
  readPermissionState,
  requestNotificationPermission,
  watchPermission,
} from '../../src/client/permission-prompt.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('notification permission', () => {
  it('maps the three Notification states and the missing API', () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    expect(readPermissionState()).toBe('granted')
    vi.stubGlobal('Notification', { permission: 'denied' })
    expect(readPermissionState()).toBe('denied')
    vi.stubGlobal('Notification', { permission: 'default' })
    expect(readPermissionState()).toBe('default')
    vi.unstubAllGlobals()
    expect(readPermissionState()).toBe('unsupported')
  })

  it('normalizes a browser request result', async () => {
    vi.stubGlobal('Notification', {
      permission: 'default',
      requestPermission: async () => 'granted',
    })
    await expect(requestNotificationPermission()).resolves.toBe('granted')
    vi.stubGlobal('Notification', {
      permission: 'default',
      requestPermission: async () => 'denied',
    })
    await expect(requestNotificationPermission()).resolves.toBe('denied')
  })

  it('does nothing outside a browser document', () => {
    const ctx = {
      effect: () => () => undefined,
      get: () => undefined,
      on: () => () => undefined,
    } satisfies ClientContext
    expect(() => installPermissionPrompt(ctx)).not.toThrow()
  })

  it('shares one PermissionStatus watcher with every consumer', async () => {
    const notification = { permission: 'default' }
    const status = { onchange: null as (() => void) | null }
    const query = vi.fn(async () => status)
    vi.stubGlobal('Notification', notification)
    vi.stubGlobal('navigator', { permissions: { query } })
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })

    const first: string[] = []
    const second: string[] = []
    const offFirst = watchPermission((state) => first.push(state))
    const offSecond = watchPermission((state) => second.push(state))
    expect(first).toEqual(['default'])
    expect(second).toEqual(['default'])
    await vi.waitFor(() => expect(status.onchange).toBeTypeOf('function'))
    expect(query).toHaveBeenCalledTimes(1)

    notification.permission = 'granted'
    status.onchange?.()
    expect(first.at(-1)).toBe('granted')
    expect(second.at(-1)).toBe('granted')

    offFirst()
    offSecond()
    expect(status.onchange).toBeNull()
  })
})
