// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportStartup } from '../../src/client/startup.ts'
import { CLIENT_HEADER } from '../../src/shared/contract.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('startup report', () => {
  it('reads dsh-market and posts the upgrade count', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/dsh-market/api/v1/updates/summary') {
        return { ok: true, json: async () => ({ updatable: 3 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    await reportStartup()
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/dsh-market/api/v1/updates/summary',
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/dnotify/startup-report',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ [CLIENT_HEADER]: '1' }),
        body: JSON.stringify({ updatable: 3 }),
      }),
    )
  })

  it('reports null after one retry when the market is absent', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/dsh-market/api/v1/updates/summary') return { ok: false, json: async () => ({}) }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    await reportStartup()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/dnotify/startup-report',
      expect.objectContaining({ body: JSON.stringify({ updatable: null }) }),
    )
  })

  it('shares one market read between concurrent reports', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/dsh-market/api/v1/updates/summary') {
        return { ok: true, json: async () => ({ updatable: 1 }) }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    const first = reportStartup()
    const second = reportStartup()
    expect(second).toBe(first)
    await Promise.all([first, second])
    const marketReads = fetchMock.mock.calls.filter(
      ([url]) => url === '/dsh-market/api/v1/updates/summary',
    )
    expect(marketReads).toHaveLength(1)
  })
})
