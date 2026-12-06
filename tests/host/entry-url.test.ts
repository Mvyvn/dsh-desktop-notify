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

  it('keeps the credential from the browser root-token exchange', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.captureRequest(`${origin}/?token=startup`)
    expect(capture.available).toBe(true)
    expect(capture.deepLink({ kind: 'session', sessionId: 's-1' })).toBe(
      `${origin}/?token=startup#${DEEP_LINK_KEY}=session%3As-1`,
    )
  })

  it('ignores non-root, tokenless, and foreign-scheme requests', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.captureRequest(`${origin}/settings?token=x`)
    capture.captureRequest(`${origin}/`)
    capture.captureRequest('file:///tmp/x?token=x')
    expect(capture.available).toBe(false)
  })

  it('does not overwrite an entry captured from the event', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.capture(`${origin}/`, [{ label: 'event', url: `${origin}/?token=event`, open: true }])
    capture.captureRequest(`${origin}/?token=request`)
    expect(capture.deepLink({ kind: 'none' })).toContain('token=event')
  })

  it('lets the authoritative event replace a provisional request capture', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.captureRequest(`${origin}/?token=request`)
    capture.capture(`${origin}/`, [{ label: 'event', url: `${origin}/?token=event`, open: true }])
    expect(capture.deepLink({ kind: 'none' })).toContain('token=event')
  })

  it('accepts only a root GET as a provisional request capture', () => {
    const capture = new EntryUrlCapture(() => origin)
    capture.captureRequest(`${origin}/?token=post`, 'POST')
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
})
