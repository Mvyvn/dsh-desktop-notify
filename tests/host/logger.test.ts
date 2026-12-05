// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { LoggerLike } from '../../src/host/dsh.ts'
import { createSafeLogger, redactValue } from '../../src/host/logger.ts'

describe('redactValue', () => {
  it('replaces capability tokens anywhere in a string', () => {
    expect(redactValue('see ddn1.abc.def now')).toBe('see [redacted] now')
  })

  it('drops sensitive field names at any depth', () => {
    expect(
      redactValue({
        token: 'x',
        nested: { cookie: 'y', keep: 1, url: 'http://127.0.0.1:3080/?token=z' },
        list: [{ deepLink: 'secret' }],
      }),
    ).toEqual({
      token: '[redacted]',
      nested: { cookie: '[redacted]', keep: 1, url: '[redacted]' },
      list: [{ deepLink: '[redacted]' }],
    })
  })

  it('leaves ordinary fields intact', () => {
    expect(redactValue({ pageId: 'p_0123456789abcdef', count: 2 })).toEqual({
      pageId: 'p_0123456789abcdef',
      count: 2,
    })
  })
})

describe('createSafeLogger', () => {
  it('redacts before forwarding and keeps the level', () => {
    const base: LoggerLike = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }
    const logger = createSafeLogger(base)
    logger.info({ token: 'secret', message: 'ddn1.a.b' }, 'plugin.started')
    expect(base.info).toHaveBeenCalledWith(
      { token: '[redacted]', message: '[redacted]' },
      'plugin.started',
    )
    logger.error({ detail: 'ok' }, 'boom')
    expect(base.error).toHaveBeenCalledWith({ detail: 'ok' }, 'boom')
  })
})
