// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Capability tokens for OS-facing click entrances.
 *
 * A token is `ddn1.<payload>.<hmac>`, where the payload binds one target to
 * this instance's origin and a fixed 24-hour expiry. Verification order is
 * format, size, signature, audience, expiry, target — every failure names a
 * code the route turns into an RFC 9457 problem.
 *
 * The key lives under `$DSH_HOME/state/dsh-desktop-notify/token.key`, created
 * once with mode 0600. A process that cannot persist it keeps an in-memory key
 * and reports degraded rather than refusing to load.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LIMITS } from '../shared/contract.ts'
import { type ClickTarget, decodeTarget, encodeTarget, type TargetKind } from '../shared/target.ts'

/** Failure codes a verifier can report. */
export type TokenVerifyFailure = 'token-invalid' | 'token-expired' | 'target-invalid'

/** Payload carried by a token. */
export interface TokenClaims {
  readonly v: 1
  readonly aud: string
  readonly t: string
  readonly k: TargetKind
  readonly exp: number
  readonly jti: string
}

/** Successful verification. */
export interface TokenVerified {
  readonly ok: true
  readonly claims: TokenClaims
  readonly target: ClickTarget
}

/** Failed verification; `jti` is present whenever the payload was readable. */
export interface TokenRejected {
  readonly ok: false
  readonly reason: TokenVerifyFailure
  readonly jti?: string
}

/** Result of verifying one token. */
export type TokenVerification = TokenVerified | TokenRejected

/** Issues and verifies tokens for one origin. */
export interface TokenService {
  readonly audience: string
  issue(target: ClickTarget, nowMs?: number): string
  verify(raw: string, nowMs?: number): TokenVerification
}

/** Options for creating a token service from an already-loaded key. */
export interface TokenServiceOptions {
  readonly secret: Uint8Array
  readonly audience: string
  readonly ttlMs?: number
  readonly now?: () => number
  readonly random?: (bytes: number) => Uint8Array
}

const VERSION = 'ddn1'
const SECRET_BYTES = 32
const SIGNATURE_BYTES = 32
const JTI_BYTES = 8
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const TOKEN_PARTS = 3

/** Join the harness home and this plugin's state directory. */
export function tokenKeyPath(home: string): string {
  return join(home, 'state', 'dsh-desktop-notify', 'token.key')
}

function sign(secret: Uint8Array, signingInput: string): Buffer {
  return createHmac('sha256', secret).update(signingInput, 'utf8').digest()
}

function isClaims(value: unknown): value is TokenClaims {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    record.v === 1 &&
    typeof record.aud === 'string' &&
    typeof record.t === 'string' &&
    typeof record.k === 'string' &&
    typeof record.exp === 'number' &&
    Number.isSafeInteger(record.exp) &&
    typeof record.jti === 'string' &&
    /^[0-9a-f]{16}$/.test(record.jti)
  )
}

function decodePayload(encoded: string): TokenClaims | null {
  if (encoded.length === 0 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null
  let text: string
  try {
    text = Buffer.from(encoded, 'base64url').toString('utf8')
  } catch {
    return null
  }
  if (text.length > LIMITS.tokenBytes) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  return isClaims(parsed) ? parsed : null
}

/**
 * Build a token service.
 *
 * `audience` must be the current instance origin, for example
 * `http://127.0.0.1:3080`; a token minted for another origin fails on `aud`.
 */
export function createTokenService(options: TokenServiceOptions): TokenService {
  if (options.secret.byteLength !== SECRET_BYTES) {
    throw new RangeError(`token secret must be ${SECRET_BYTES} bytes`)
  }
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const now = options.now ?? Date.now
  const random = options.random ?? ((bytes: number) => randomBytes(bytes))

  return {
    audience: options.audience,

    issue(target, nowMs = now()): string {
      const payload: TokenClaims = {
        v: 1,
        aud: options.audience,
        t: encodeTarget(target),
        k: target.kind,
        exp: Math.floor((nowMs + ttlMs) / 1000),
        jti: Buffer.from(random(JTI_BYTES)).toString('hex'),
      }
      const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const signingInput = `${VERSION}.${body}`
      return `${signingInput}.${sign(options.secret, signingInput).toString('base64url')}`
    },

    verify(raw, nowMs = now()): TokenVerification {
      if (typeof raw !== 'string' || raw.length > LIMITS.tokenBytes) {
        return { ok: false, reason: 'token-invalid' }
      }
      const parts = raw.split('.')
      if (parts.length !== TOKEN_PARTS || parts[0] !== VERSION) {
        return { ok: false, reason: 'token-invalid' }
      }
      const [, body, signaturePart] = parts
      if (body === undefined || signaturePart === undefined) {
        return { ok: false, reason: 'token-invalid' }
      }
      let signature: Buffer
      try {
        signature = Buffer.from(signaturePart, 'base64url')
      } catch {
        return { ok: false, reason: 'token-invalid' }
      }
      if (signature.byteLength !== SIGNATURE_BYTES) return { ok: false, reason: 'token-invalid' }

      const expected = sign(options.secret, `${VERSION}.${body}`)
      if (!timingSafeEqual(signature, expected)) return { ok: false, reason: 'token-invalid' }

      const claims = decodePayload(body)
      if (claims === null) return { ok: false, reason: 'token-invalid' }
      if (claims.aud !== options.audience)
        return { ok: false, reason: 'token-invalid', jti: claims.jti }
      if (claims.exp * 1000 <= nowMs) return { ok: false, reason: 'token-expired', jti: claims.jti }

      const target = decodeTarget(claims.t)
      if (target === null || target.kind !== claims.k) {
        return { ok: false, reason: 'target-invalid', jti: claims.jti }
      }
      return { ok: true, claims, target }
    },
  }
}

/** Outcome of loading or creating the persistent secret. */
export interface SecretLoadResult {
  readonly secret: Buffer
  /** True when the key could not be persisted; old tokens stop verifying after restart. */
  readonly degraded: boolean
  readonly reason?: 'unreadable' | 'invalid' | 'unwritable'
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function isExisting(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  const code = (error as { code?: unknown }).code
  return code === 'EEXIST' || code === 'EPERM'
}

async function readSecret(path: string): Promise<Buffer | null> {
  try {
    const value = await readFile(path)
    return value.byteLength === SECRET_BYTES ? value : null
  } catch {
    return null
  }
}

let temporaryCounter = 0

/** Replace an invalid key: rename over it, or unlink first where rename cannot overwrite. */
async function replaceSecret(temporary: string, path: string): Promise<boolean> {
  try {
    await rename(temporary, path)
    return true
  } catch {
    try {
      await unlink(path)
      await rename(temporary, path)
      return true
    } catch {
      return false
    }
  }
}

/**
 * Load the persistent secret, creating it when absent.
 *
 * Creation writes a private temporary file and hard-links it into place, so
 * two concurrent starts agree on one key and a reader never observes a partial
 * write. Filesystems without hard links fall back to exclusive create. A
 * present-but-invalid file is replaced, because keeping it would make every
 * token from this instance unverifiable.
 */
export async function loadOrCreateSecret(
  path: string,
  random: (bytes: number) => Uint8Array = (bytes) => randomBytes(bytes),
): Promise<SecretLoadResult> {
  const existing = await readSecret(path)
  if (existing !== null) return { secret: existing, degraded: false }

  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  } catch {
    return { secret: Buffer.from(random(SECRET_BYTES)), degraded: true, reason: 'unwritable' }
  }

  const secret = Buffer.from(random(SECRET_BYTES))
  temporaryCounter += 1
  const nonce = Buffer.from(random(6)).toString('hex')
  const temporary = `${path}.${process.pid}.${temporaryCounter}.${nonce}.tmp`
  try {
    await writeFile(temporary, secret, { flag: 'wx', mode: 0o600 })
  } catch {
    return { secret, degraded: true, reason: 'unwritable' }
  }

  try {
    try {
      await link(temporary, path)
      return { secret, degraded: false }
    } catch (error) {
      if (isExisting(error)) {
        const winner = await readSecret(path)
        if (winner !== null) return { secret: winner, degraded: false }
        return (await replaceSecret(temporary, path))
          ? { secret, degraded: false }
          : { secret, degraded: true, reason: 'invalid' }
      }
      // Hard links are unavailable on some filesystems; exclusive create is
      // still safe because the content is written in one short call.
      try {
        await writeFile(path, secret, { flag: 'wx', mode: 0o600 })
        return { secret, degraded: false }
      } catch (fallbackError) {
        if (isExisting(fallbackError)) {
          const winner = await readSecret(path)
          if (winner !== null) return { secret: winner, degraded: false }
          return (await replaceSecret(temporary, path))
            ? { secret, degraded: false }
            : { secret, degraded: true, reason: 'invalid' }
        }
        if (isMissing(fallbackError)) return { secret, degraded: true, reason: 'unwritable' }
        return { secret, degraded: true, reason: 'unwritable' }
      }
    }
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}
