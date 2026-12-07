// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import { postPageReport, reconnectRequested } from '../../src/client/report.ts'
import { CLIENT_HEADER, CLIENT_HEADER_VALUE, type PageReport } from '../../src/shared/contract.ts'

const report: PageReport = {
  pageId: 'p_0123456789abcdef',
  seq: 7,
  focused: true,
  visibility: 'visible',
  sessionId: null,
  path: '/',
  runtime: 'web',
  permission: 'granted',
  browserReady: true,
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('postPageReport', () => {
  it('sends the client header and asks for a reconnect when the host does', async () => {
    const fetchImpl = vi.fn(async () => response({ accepted: true, stream: 'reconnect' }))
    const result = await postPageReport(report, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(result).toEqual({ reconnect: true })
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)[CLIENT_HEADER]).toBe(CLIENT_HEADER_VALUE)
    expect(init.keepalive).toBeFalsy()
  })

  it('treats a plain acknowledgement as no request', async () => {
    const fetchImpl = vi.fn(async () => response({ accepted: true }))
    expect(
      await postPageReport(report, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({ reconnect: false })
  })

  it('never asks for a reconnect on a failed or unreadable answer', async () => {
    const failed = vi.fn(async () => response({ stream: 'reconnect' }, 500))
    expect(await postPageReport(report, { fetchImpl: failed as unknown as typeof fetch })).toEqual({
      reconnect: false,
    })
    const garbage = vi.fn(async () => new Response('nope', { status: 200 }))
    expect(await postPageReport(report, { fetchImpl: garbage as unknown as typeof fetch })).toEqual(
      {
        reconnect: false,
      },
    )
    const thrown = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await postPageReport(report, { fetchImpl: thrown as unknown as typeof fetch })).toEqual({
      reconnect: false,
    })
  })

  it('keeps a keepalive report independent of a timeout timer', async () => {
    const fetchImpl = vi.fn(async () => response({ accepted: true }))
    await postPageReport(report, {
      keepalive: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit
    expect(init.keepalive).toBe(true)
    expect(init.signal).toBeUndefined()
  })

  it('does not read the body of an unload report', async () => {
    const json = vi.fn(async () => ({ accepted: true, stream: 'reconnect' }))
    const fetchImpl = vi.fn(async () => {
      const answer = response({ accepted: true, stream: 'reconnect' })
      Object.assign(answer, { json })
      return answer
    })
    // There is no page left to reconnect, so the answer is not parsed.
    expect(
      await postPageReport(report, {
        keepalive: true,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toEqual({ reconnect: false })
    expect(json).not.toHaveBeenCalled()
  })
})

describe('reconnectRequested', () => {
  it('accepts only the explicit request', () => {
    expect(reconnectRequested({ stream: 'reconnect' })).toBe(true)
    expect(reconnectRequested({ accepted: true })).toBe(false)
    expect(reconnectRequested({ stream: 'other' })).toBe(false)
    expect(reconnectRequested(null)).toBe(false)
    expect(reconnectRequested('reconnect')).toBe(false)
    expect(reconnectRequested(undefined)).toBe(false)
  })
})
