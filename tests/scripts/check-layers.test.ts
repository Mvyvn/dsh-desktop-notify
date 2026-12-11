// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { importSpecs, stripComments } from '../../scripts/check-layers-lib.mjs'

describe('check-layers import extraction', () => {
  it('ignores imports that only appear in comments', () => {
    const source = [
      "// import { page } from '../client/page'",
      "/* import { page } from '../client/page' */",
      'export const host = 1',
      '',
    ].join('\n')
    expect(importSpecs(source)).toEqual([])
  })

  it('keeps line breaks and string contents when stripping comments', () => {
    const source = "const url = 'https://example.test/a'\n// note\nconst b = 1\n"
    expect(stripComments(source)).toBe(
      "const url = 'https://example.test/a'\n       \nconst b = 1\n",
    )
  })

  it('finds static, side-effect and dynamic imports with accurate lines', () => {
    const source = [
      "import { a } from './shared/a.ts'",
      "export { b } from './shared/b.ts'",
      "import './shared/side.ts'",
      "const lazy = import('./shared/lazy.ts')",
      '',
    ].join('\n')
    expect(importSpecs(source)).toEqual([
      { spec: './shared/a.ts', line: 1 },
      { spec: './shared/b.ts', line: 2 },
      { spec: './shared/side.ts', line: 3 },
      { spec: './shared/lazy.ts', line: 4 },
    ])
  })

  it('finds an import written across several lines', () => {
    const source = ['import {', '  page,', "} from '../client/page'", ''].join('\n')
    expect(importSpecs(source)).toEqual([{ spec: '../client/page', line: 1 }])
  })
})
