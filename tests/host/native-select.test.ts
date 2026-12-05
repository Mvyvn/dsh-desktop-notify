// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import { selectBackend } from '../../src/host/native/select.ts'

describe('selectBackend', () => {
  it('selects the Windows toast backend on win32', async () => {
    const backend = selectBackend({ platform: 'win32' })
    expect(backend?.kind).toBe('win32-toast')
    await backend?.dispose()
  })

  it('selects the D-Bus backend on linux', async () => {
    const onActivate = vi.fn()
    const backend = selectBackend({
      platform: 'linux',
      onActivate,
      onError: () => undefined,
    })
    expect(backend?.kind).toBe('linux-dbus')
    await backend?.dispose()
  })

  it('selects nothing on an unsupported platform', () => {
    expect(selectBackend({ platform: 'darwin' })).toBeNull()
  })
})
