// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The click target, its four wire states, and the only decoder the host and
 * the browser half share.
 *
 * The wire form is a closed grammar rather than a URL: `none`, `session:<id>`,
 * `page:<builtin>`, `url:<percent-encoded>`. Decoding never guesses — an
 * unknown prefix, a missing id, or a value outside the published limits is
 * `null`, and every caller turns that into `target-invalid`.
 */

/** Pages the plugin may open without a session identity. */
export const BUILTIN_PAGES = ['settings-plugins', 'plugins'] as const

/** One of {@link BUILTIN_PAGES}. */
export type BuiltinPage = (typeof BUILTIN_PAGES)[number]

/** What a notification click should open. */
export type ClickTarget =
  | { readonly kind: 'none' }
  | { readonly kind: 'session'; readonly sessionId: string }
  | { readonly kind: 'page'; readonly page: BuiltinPage }
  | { readonly kind: 'url'; readonly url: string }

/** Target discriminants, in wire-prefix order. */
export const TARGET_KINDS = ['none', 'session', 'page', 'url'] as const

/** One target discriminant. */
export type TargetKind = (typeof TARGET_KINDS)[number]

/** Session ids are DSH-owned opaque strings with a conservative charset. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

/** Longest accepted `url:` target, in UTF-16 code units. */
export const TARGET_URL_MAX = 2048

/** Longest accepted wire form, in UTF-16 code units. */
export const TARGET_WIRE_MAX = 2048 + 16

const SESSION_PREFIX = 'session:'
const PAGE_PREFIX = 'page:'
const URL_PREFIX = 'url:'

/**
 * Encode a target into its wire form.
 *
 * A `session` target whose id violates {@link SESSION_ID_PATTERN} or a `url`
 * target outside the published limits is a programming error at the boundary
 * that built it; this function throws instead of emitting a wire form the
 * decoder would reject.
 */
export function encodeTarget(target: ClickTarget): string {
  switch (target.kind) {
    case 'none':
      return 'none'
    case 'session':
      if (!SESSION_ID_PATTERN.test(target.sessionId)) {
        throw new RangeError(`invalid session id: ${JSON.stringify(target.sessionId)}`)
      }
      return `${SESSION_PREFIX}${target.sessionId}`
    case 'page':
      return `${PAGE_PREFIX}${target.page}`
    case 'url':
      validateUrl(target.url)
      return `${URL_PREFIX}${encodeURIComponent(target.url)}`
  }
}

/**
 * Decode a wire form; `null` means the value is not a target this version
 * understands. The caller reports `target-invalid` and never substitutes a
 * default.
 */
export function decodeTarget(wire: string): ClickTarget | null {
  if (wire.length === 0 || wire.length > TARGET_WIRE_MAX) return null
  if (wire === 'none') return { kind: 'none' }

  if (wire.startsWith(SESSION_PREFIX)) {
    const sessionId = wire.slice(SESSION_PREFIX.length)
    return SESSION_ID_PATTERN.test(sessionId) ? { kind: 'session', sessionId } : null
  }

  if (wire.startsWith(PAGE_PREFIX)) {
    const page = wire.slice(PAGE_PREFIX.length)
    return isBuiltinPage(page) ? { kind: 'page', page } : null
  }

  if (wire.startsWith(URL_PREFIX)) {
    const encoded = wire.slice(URL_PREFIX.length)
    let url: string
    try {
      url = decodeURIComponent(encoded)
    } catch {
      return null
    }
    return isValidUrl(url) ? { kind: 'url', url } : null
  }

  return null
}

/** Whether `value` is one of the two built-in pages. */
export function isBuiltinPage(value: string): value is BuiltinPage {
  return (BUILTIN_PAGES as readonly string[]).includes(value)
}

/**
 * Whether `url` is an absolute `http:`/`https:` URL a click may open.
 *
 * Credentials are rejected: a click target is user-facing content, and a URL
 * carrying a password would be handed to the system browser as-is.
 */
export function isValidUrl(url: string): boolean {
  if (url.length === 0 || url.length > TARGET_URL_MAX) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (parsed.hostname.length === 0) return false
  return parsed.username === '' && parsed.password === ''
}

function validateUrl(url: string): void {
  if (!isValidUrl(url)) throw new RangeError(`invalid url target: ${JSON.stringify(url)}`)
}
