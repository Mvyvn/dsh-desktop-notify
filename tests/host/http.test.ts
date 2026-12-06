// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { isLoopbackRequest, isSameOrigin } from '../../src/host/routes/http.ts'
import { fakeRequest } from './fake-http.ts'

describe('route origin admission', () => {
  it('accepts the webserver origin when a reverse proxy rewrites Host', () => {
    const req = fakeRequest({
      url: '/',
      headers: { origin: 'https://public.example', host: '127.0.0.1:3080' },
    })
    expect(isSameOrigin(req, 'https://public.example')).toBe(true)
    expect(isSameOrigin(req)).toBe(false)
  })

  it('still rejects a cross-site fetch and an unknown origin', () => {
    const crossSite = fakeRequest({
      url: '/',
      headers: {
        origin: 'https://public.example',
        host: '127.0.0.1:3080',
        'sec-fetch-site': 'cross-site',
      },
    })
    expect(isSameOrigin(crossSite, 'https://public.example')).toBe(false)
    const unknown = fakeRequest({
      url: '/',
      headers: { origin: 'https://evil.example', host: '127.0.0.1:3080' },
    })
    expect(isSameOrigin(unknown, 'https://public.example')).toBe(false)
  })
})

describe('loopback detection', () => {
  it('accepts IPv4 and IPv6 loopback', () => {
    expect(isLoopbackRequest(fakeRequest({ url: '/', remoteAddress: '127.0.0.1' }))).toBe(true)
    expect(isLoopbackRequest(fakeRequest({ url: '/', remoteAddress: '::1' }))).toBe(true)
    expect(isLoopbackRequest(fakeRequest({ url: '/', remoteAddress: '::ffff:127.0.0.1' }))).toBe(
      true,
    )
  })

  it('treats LAN and forwarded requests as remote', () => {
    expect(isLoopbackRequest(fakeRequest({ url: '/', remoteAddress: '10.0.0.5' }))).toBe(false)
    expect(
      isLoopbackRequest(
        fakeRequest({
          url: '/',
          remoteAddress: '127.0.0.1',
          headers: { 'x-forwarded-for': '203.0.113.7' },
        }),
      ),
    ).toBe(false)
  })
})
