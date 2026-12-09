// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { ClientContext, SlotRegisterOptions } from '../../src/client/dsh-ctx.ts'
import { applyKindPatch, type ReactLike, registerSettingsUi } from '../../src/client/settings-ui.ts'
import { normalizeKindSettings } from '../../src/shared/kinds.ts'

function fakeReact(): ReactLike {
  return {
    createElement: vi.fn(() => ({})),
    useState: vi.fn(),
    useEffect: vi.fn(),
  }
}

function fakeContext(withSlots: boolean): {
  readonly ctx: ClientContext
  readonly registered: SlotRegisterOptions[]
} {
  const registered: SlotRegisterOptions[] = []
  const slots = withSlots
    ? {
        inject: (_key: string, callback: () => unknown) => callback(),
        register: (options: SlotRegisterOptions) => {
          registered.push(options)
          return {}
        },
      }
    : undefined
  return {
    ctx: {
      effect: (execute) => {
        execute()
        return () => undefined
      },
      get: () => undefined,
      on: () => () => undefined,
      configForms: {
        get: () => ({
          getSnapshot: () => ({ status: 'ready', value: {}, writable: true }),
          subscribe: () => () => undefined,
          set: async () => true,
        }),
      },
      ...(slots === undefined ? {} : { slots }),
    },
    registered,
  }
}

describe('settings page registration', () => {
  it('registers the bundle configuration seat under the package name', () => {
    const test = fakeContext(true)
    expect(registerSettingsUi(test.ctx, { react: fakeReact() })).toBe(true)
    expect(test.registered).toEqual([
      {
        name: 'plugins.bundle.config',
        key: '@yunaxis/dsh-desktop-notify',
        locale: 'dsh-desktop-notify',
      },
    ])
  })

  it('stays out of the way when the shell has no slots', () => {
    const test = fakeContext(false)
    expect(registerSettingsUi(test.ctx, { react: fakeReact() })).toBe(false)
  })

  it('patches one kind without mutating or dropping the others', () => {
    const before = normalizeKindSettings(undefined)
    const after = applyKindPatch(before, 'job-settled', { enabled: false, silence: 'tab' })
    expect(after).toHaveLength(before.length)
    expect(after.find((row) => row.kind === 'job-settled')).toEqual({
      kind: 'job-settled',
      enabled: false,
      silence: 'tab',
    })
    expect(before.find((row) => row.kind === 'job-settled')?.enabled).toBe(true)
    expect(after.find((row) => row.kind === 'turn-end')).toEqual(
      before.find((row) => row.kind === 'turn-end'),
    )
  })
})
