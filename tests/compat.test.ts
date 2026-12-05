// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { isSupportedDshVersion } from '../src/host/compat.ts'
import { SUPPORTED_DSH_RANGE } from '../src/shared/version.ts'

describe('DSH compatibility range', () => {
  it('accepts the supported prerelease line and 0.2.3', () => {
    for (const version of ['0.2.2-rc.1', '0.2.2-rc.5', '0.2.2', '0.2.3']) {
      expect(isSupportedDshVersion(version), version).toBe(true)
    }
  })

  it('rejects versions outside the window', () => {
    for (const version of ['0.2.1', '0.2.4', '0.3.0', '1.0.0', '0.2.3-rc.1', 'not-a-version', '']) {
      expect(isSupportedDshVersion(version), version).toBe(false)
    }
  })

  it('matches package.json engines.dsh', async () => {
    const { readFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const manifest = JSON.parse(
      await readFile(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    ) as { engines?: { dsh?: string } }
    expect(manifest.engines?.dsh).toBe(SUPPORTED_DSH_RANGE)
  })
})
