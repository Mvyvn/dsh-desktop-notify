// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { restartFirefox } from '../../src/host/firefox-restart.ts'

describe('restartFirefox', () => {
  it('reports unsupported platforms without spawning a process', async () => {
    await expect(restartFirefox('/tmp/profile', undefined, 'linux')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
    })
    await expect(restartFirefox('/tmp/profile', undefined, 'darwin')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })
})
