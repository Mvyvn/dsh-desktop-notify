// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { Activator } from '../../src/host/activator.ts'
import type { LoggerLike } from '../../src/host/dsh.ts'
import { createNativeActivation } from '../../src/host/native-activation.ts'
import { createTokenService } from '../../src/host/token.ts'

const NOW = 1_767_225_600_000
const ORIGIN = 'http://127.0.0.1:3080'

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function tokenService() {
  return createTokenService({
    secret: new Uint8Array(32).fill(4),
    audience: ORIGIN,
    now: () => NOW,
    random: (bytes) => new Uint8Array(bytes).fill(3),
  })
}

function setup() {
  const token = tokenService()
  const activate = vi.fn(async () => ({
    kind: 'opened' as const,
    clickId: 'c_0123456789abcdef',
    url: 'https://example.com/',
  }))
  const activator: Activator = {
    activate: activate as unknown as Activator['activate'],
    plan: vi.fn() as unknown as Activator['plan'],
  }
  const handler = createNativeActivation({ token, activator, log: logger })
  return { token, activate, handler }
}

describe('createNativeActivation', () => {
  it('verifies the token and runs the shared activator', async () => {
    const test = setup()
    const raw = test.token.issue({ kind: 'session', sessionId: 'session-a' })
    await test.handler(`${ORIGIN}/dnotify/activate?t=${encodeURIComponent(raw)}`)
    expect(test.activate).toHaveBeenCalledWith(
      { kind: 'session', sessionId: 'session-a' },
      'protocol',
    )
  })

  it('ignores malformed URLs, foreign schemes, and missing tokens', async () => {
    const test = setup()
    await test.handler('not a url')
    await test.handler('file:///tmp/x?t=ddn1.a.b')
    await test.handler(`${ORIGIN}/dnotify/activate`)
    expect(test.activate).not.toHaveBeenCalled()
  })

  it('ignores a tampered or expired token', async () => {
    const test = setup()
    const tampered = test.token.issue({ kind: 'none' }).replace(/.$/, 'A')
    await test.handler(`${ORIGIN}/dnotify/activate?t=${encodeURIComponent(tampered)}`)
    const expired = createTokenService({
      secret: new Uint8Array(32).fill(4),
      audience: ORIGIN,
      ttlMs: 1,
      now: () => NOW,
    }).issue({ kind: 'none' })
    await test.handler(`${ORIGIN}/dnotify/activate?t=${encodeURIComponent(expired)}`)
    expect(test.activate).not.toHaveBeenCalled()
  })
})
