// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it } from 'vitest'
import { buildDeepLink, DEEP_LINK_KEY, EntryUrlCapture } from '../../src/host/entry-url.ts'

describe('buildDeepLink', () => {
  it('attaches the encoded wire form as a fragment', () => {
    const link = buildDeepLink('http://127.0.0.1:3080/', { kind: 'session', sessionId: 's-1' })
    expect(link).toBe(`http://127.0.0.1:3080/#${DEEP_LINK_KEY}=session%3As-1`)
  })

  it('replaces an existing fragment instead of appending to it', () => {
    const link = buildDeepLink('http://127.0.0.1:3080/?token=abc#old', { kind: 'none' })
    expect(link).toBe(`http://127.0.0.1:3080/?token=abc#${DEEP_LINK_KEY}=none`)
  })

  it('rejects non-http and credential-bearing bases', () => {
    expect(() => buildDeepLink('file:///tmp/x', { kind: 'none' })).toThrow(RangeError)
    expect(() => buildDeepLink('https://user:pass@example.com/', { kind: 'none' })).toThrow(
      RangeError,
    )
  })
})

describe('EntryUrlCapture', () => {
  const origin = 'http://127.0.0.1:3080'

  it('never puts the entry credential in a page deep link', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [
      { label: 'dsh web', url: `${origin}/?token=secret`, open: true },
    ])
    expect(capture.pageDeepLink({ kind: 'session', sessionId: 's-1' })).toBe(
      `${origin}/#${DEEP_LINK_KEY}=session%3As-1`,
    )
    // The credentialed form still exists for a tab that needs a session.
    expect(capture.deepLink({ kind: 'session', sessionId: 's-1' })).toContain('token=secret')
  })

  it('keeps the first same-origin entry and ignores foreign origins', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [
      { label: 'other', url: 'http://127.0.0.1:3999/?token=foreign', open: true },
      { label: 'dsh web', url: `${origin}/?token=secret`, open: true },
    ])
    expect(capture.available).toBe(true)
    expect(capture.deepLink({ kind: 'session', sessionId: 's-1' })).toBe(
      `${origin}/?token=secret#${DEEP_LINK_KEY}=session%3As-1`,
    )
  })

  it('does not overwrite a captured entry', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [{ label: 'first', url: `${origin}/?token=one`, open: true }])
    capture.capture(`${origin}/`, [{ label: 'second', url: `${origin}/?token=two`, open: true }])
    expect(capture.deepLink({ kind: 'none' })).toContain('token=one')
  })

  it('falls back to the origin when nothing was captured', () => {
    const capture = new EntryUrlCapture(() => origin)
    expect(capture.available).toBe(false)
    expect(capture.deepLink({ kind: 'page', page: 'plugins' })).toBe(
      `${origin}/#${DEEP_LINK_KEY}=page%3Aplugins`,
    )
  })

  it('keeps the credential after the host confirms the exchange', () => {
    const capture = new EntryUrlCapture(() => origin)
    const candidate = capture.captureRequest(`${origin}/?token=startup`)
    expect(candidate).toBe(`${origin}/?token=startup`)
    // A request alone is not proof of authentication.
    expect(capture.available).toBe(false)
    capture.confirm(candidate ?? '', 302)
    expect(capture.available).toBe(true)
    expect(capture.deepLink({ kind: 'session', sessionId: 's-1' })).toBe(
      `${origin}/?token=startup#${DEEP_LINK_KEY}=session%3As-1`,
    )
  })

  it('does not trust a rejected root-token exchange', () => {
    const capture = new EntryUrlCapture(() => origin)
    const candidate = capture.captureRequest(`${origin}/?token=garbage`)
    capture.confirm(candidate ?? '', 401)
    expect(capture.available).toBe(false)
    expect(capture.deepLink({ kind: 'none' })).not.toContain('token=garbage')
  })

  it('keeps a real exchange even while another candidate is pending', () => {
    const capture = new EntryUrlCapture(() => origin)
    const forged = capture.captureRequest(`${origin}/?token=garbage`)
    const real = capture.captureRequest(`${origin}/?token=real`)
    expect(forged).not.toBeNull()
    expect(real).toBe(`${origin}/?token=real`)
    capture.confirm(real ?? '', 303)
    capture.confirm(forged ?? '', 401)
    expect(capture.available).toBe(true)
    expect(capture.deepLink({ kind: 'none' })).toContain('token=real')
  })

  it('ignores a root-token request that already carries the DSH session', () => {
    const capture = new EntryUrlCapture(() => origin)
    // DSH redirects such a request too, but it mints no new session, so the
    // URL would not authenticate a browser that still needs the cookie.
    expect(
      capture.captureRequest(`${origin}/?token=garbage`, 'GET', 'dsh-auth-abc123=xyz'),
    ).toBeNull()
    expect(capture.available).toBe(false)
  })

  it('still accepts a root-token request with unrelated cookies', () => {
    const capture = new EntryUrlCapture(() => origin)
    expect(capture.captureRequest(`${origin}/?token=real`, 'GET', 'theme=dark; other=1')).toBe(
      `${origin}/?token=real`,
    )
  })

  it('promotes only 2xx and 3xx answers', () => {
    for (const status of [199, 200, 204, 301, 304, 399]) {
      const capture = new EntryUrlCapture(() => origin)
      const candidate = capture.captureRequest(`${origin}/?token=${status}`)
      capture.confirm(candidate ?? '', status)
      expect(capture.available, `status ${status}`).toBe(status >= 200 && status < 400)
    }
    for (const status of [400, 401, 403, 500]) {
      const capture = new EntryUrlCapture(() => origin)
      const candidate = capture.captureRequest(`${origin}/?token=${status}`)
      capture.confirm(candidate ?? '', status)
      expect(capture.available, `status ${status}`).toBe(false)
    }
  })

  it('ignores a confirmation for a different candidate', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.captureRequest(`${origin}/?token=first`)
    capture.confirm(`${origin}/?token=second`, 200)
    expect(capture.available).toBe(false)
  })

  it('forgets a candidate whose response closed without finishing', () => {
    const capture = new EntryUrlCapture(() => origin)
    const candidate = capture.captureRequest(`${origin}/?token=aborted`)
    capture.discard(candidate ?? '')
    // The slot is free again: a later exchange may be considered.
    expect(capture.captureRequest(`${origin}/?token=next`)).toBe(`${origin}/?token=next`)
  })

  it('ignores non-root, tokenless, and foreign-scheme requests', () => {
    const capture = new EntryUrlCapture(() => origin)
    expect(capture.captureRequest(`${origin}/settings?token=x`)).toBeNull()
    expect(capture.captureRequest(`${origin}/`)).toBeNull()
    expect(capture.captureRequest('file:///tmp/x?token=x')).toBeNull()
    expect(capture.available).toBe(false)
  })

  it('does not overwrite an entry captured from the event', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [{ label: 'event', url: `${origin}/?token=event`, open: true }])
    expect(capture.captureRequest(`${origin}/?token=request`)).toBeNull()
    expect(capture.deepLink({ kind: 'none' })).toContain('token=event')
  })

  it('lets the authoritative event replace a provisional request capture', () => {
    const capture = new EntryUrlCapture(() => origin)
    const candidate = capture.captureRequest(`${origin}/?token=request`)
    capture.capture(`${origin}/`, [{ label: 'event', url: `${origin}/?token=event`, open: true }])
    // A late confirmation of the superseded candidate must not win.
    capture.confirm(candidate ?? '', 302)
    expect(capture.available).toBe(true)
    expect(capture.deepLink({ kind: 'none' })).toContain('token=event')
  })

  it('accepts only a root GET as a provisional request capture', () => {
    const capture = new EntryUrlCapture(() => origin)
    expect(capture.captureRequest(`${origin}/?token=post`, 'POST')).toBeNull()
    expect(capture.available).toBe(false)
  })
  it('forgets the credential on reset', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [{ label: 'x', url: `${origin}/?token=x`, open: true }])
    capture.reset()
    expect(capture.available).toBe(false)
    expect(capture.deepLink({ kind: 'none' })).not.toContain('token=x')
  })

  it('rejects credential-bearing entry URLs', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [
      { label: 'bad', url: 'http://user:pass@127.0.0.1:3080/?token=x', open: true },
    ])
    expect(capture.available).toBe(false)
  })

  it('asks the host for an entry when the startup announcement was missed', () => {
    let asked = 0
    const capture = new EntryUrlCapture(
      () => origin,
      () => {
        asked += 1
        return [{ label: 'dsh web', url: `${origin}/?token=collected`, open: true }]
      },
    )
    expect(capture.available).toBe(false)
    expect(capture.deepLink({ kind: 'none' })).toBe(
      `${origin}/?token=collected#${DEEP_LINK_KEY}=none`,
    )
    // The collected credential is kept: a second link does not ask again.
    capture.deepLink({ kind: 'none' })
    expect(asked).toBe(1)
  })

  it('keeps the bare origin when the provider has nothing usable', () => {
    const capture = new EntryUrlCapture(
      () => origin,
      () => [{ label: 'foreign', url: 'http://127.0.0.1:3999/?token=other', open: true }],
    )
    expect(capture.deepLink({ kind: 'page', page: 'plugins' })).toBe(
      `${origin}/#${DEEP_LINK_KEY}=page%3Aplugins`,
    )
  })

  it('keeps the bare origin when the collection fails', () => {
    const capture = new EntryUrlCapture(
      () => origin,
      () => {
        throw new Error('no listeners')
      },
    )
    expect(capture.deepLink({ kind: 'none' })).toBe(`${origin}/#${DEEP_LINK_KEY}=none`)
  })
})
