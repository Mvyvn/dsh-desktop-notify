// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLUGIN_VERSION } from '../../src/shared/version.ts'

describe('published version', () => {
  it('matches package.json', async () => {
    const manifest = JSON.parse(
      await readFile(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
    ) as {
      version?: unknown
    }
    expect(manifest.version).toBe(PLUGIN_VERSION)
  })
})
