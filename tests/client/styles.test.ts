// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureStyles, STYLE_ID, STYLE_TEXT } from '../../src/client/styles.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('plugin page styles', () => {
  it('scopes every visual rule under the plugin wrapper', () => {
    expect(STYLE_TEXT).toContain('[data-ddn-ui]')
    expect(STYLE_TEXT).toContain('[data-ddn-ui].ddn-overlay')
    expect(STYLE_TEXT).toContain('[data-ddn-ui].ddn-settings')
    expect(STYLE_TEXT).not.toContain('transition: all')
  })

  it('animates the switch with transform, not layout offsets', () => {
    expect(STYLE_TEXT).toContain('transform: translateX(1rem)')
    expect(STYLE_TEXT).not.toContain('transition: left')
  })

  it('ships a reduced-motion branch and visible focus rings', () => {
    expect(STYLE_TEXT).toContain('@media (prefers-reduced-motion: reduce)')
    expect(STYLE_TEXT).toContain(':focus-visible')
    expect(STYLE_TEXT).toContain('outline: 2px solid')
  })

  it('injects once and refreshes stale contents after hot reload', () => {
    const created: { id: string; textContent: string }[] = []
    const head = { append: vi.fn() }
    vi.stubGlobal('document', {
      getElementById: () => created[0] ?? null,
      createElement: () => {
        const element = { id: '', textContent: '' }
        created.push(element)
        return element
      },
      head,
    })

    ensureStyles()
    expect(head.append).toHaveBeenCalledTimes(1)
    expect(created[0]?.id).toBe(STYLE_ID)

    const first = created[0]
    if (first !== undefined) first.textContent = 'stale'
    ensureStyles()
    expect(head.append).toHaveBeenCalledTimes(1)
    expect(created[0]?.textContent).toBe(STYLE_TEXT)
  })

  it('does nothing outside a browser document', () => {
    expect(() => ensureStyles()).not.toThrow()
  })
})
