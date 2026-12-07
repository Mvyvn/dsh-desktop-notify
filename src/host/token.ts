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
 * A verified token is also single-use: `consume()` reserves its `jti` before
 * the click runs, so a repeated URL cannot activate twice. `release()` returns
 * a reservation when the attempt produced no effect, which keeps "click again"
 * working after a transient failure without reopening a completed click.
 *
 * The key lives under `$DSH_HOME/state/dsh-desktop-notify/token.key`, created
 * once with mode 0600. Reading an existing key proves that it is a regular
 * file, owned by this user, not multiply linked, and private; an unsafe file is
 * replaced instead of trusted, because a key someone else can write makes every
 * token forgeable. A process that cannot persist it keeps an in-memory key and
 * reports degraded rather than refusing to load.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, link, lstat, mkdir, open, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LIMITS } from '../shared/contract.ts'
import { type ClickTarget, decodeTarget, encodeTarget, type TargetKind } from '../shared/target.ts'

/** Failure codes a verifier can report. */
export type TokenVerifyFailure =
  | 'token-invalid'
  | 'token-expired'
  | 'target-invalid'
  | 'token-reused'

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
  /** Stateless verification; never reserves the token. */
  verify(raw: string, nowMs?: number): TokenVerification
  /** Verify and atomically reserve the `jti`; a second use fails as `token-reused`. */
  consume(raw: string, nowMs?: number): TokenVerification
  /** Return a reservation whose click had no effect. */
  release(jti: string): void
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
/** How many reserved tokens are remembered at once; older ones are evicted. */
const MAX_RESERVED = 4096
/** Reservations are pruned on use at most this often. */
const PRUNE_INTERVAL_MS = 60_000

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
 * Reservations of consumed `jti` values.
 *
 * The map is bounded and pruned: entries carry the token's own expiry, so a
 * pruned reservation is one whose token can no longer verify anyway. A burst
 * past the bound evicts the oldest reservation first; the oldest 24-hour token
 * is also the least likely to be presented again.
 */
class ConsumedTokens {
  private readonly entries = new Map<string, number>()
  private nextPruneAt = 0

  has(jti: string): boolean {
    return this.entries.has(jti)
  }

  reserve(jti: string, expiresAtMs: number, nowMs: number): void {
    // Prune on a cadence, not on every reservation: resetting the deadline on
    // each call would keep a busy process from ever reclaiming expired entries.
    if (this.nextPruneAt === 0 || nowMs >= this.nextPruneAt) {
      this.prune(nowMs)
      this.nextPruneAt = nowMs + PRUNE_INTERVAL_MS
    }
    if (this.entries.size >= MAX_RESERVED) this.prune(nowMs)
    while (this.entries.size >= MAX_RESERVED) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    this.entries.set(jti, expiresAtMs)
  }

  release(jti: string): void {
    this.entries.delete(jti)
  }

  get size(): number {
    return this.entries.size
  }

  private prune(nowMs: number): void {
    for (const [jti, expiresAtMs] of this.entries) {
      if (expiresAtMs <= nowMs) this.entries.delete(jti)
    }
  }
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
  const consumed = new ConsumedTokens()

  const verifyToken = (raw: string, nowMs: number): TokenVerification => {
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
  }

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
      return verifyToken(raw, nowMs)
    },

    consume(raw, nowMs = now()): TokenVerification {
      // Verification and reservation run in one synchronous step: two requests
      // carrying the same token cannot both observe an unused `jti`.
      const verified = verifyToken(raw, nowMs)
      if (!verified.ok) return verified
      const jti = verified.claims.jti
      if (consumed.has(jti)) return { ok: false, reason: 'token-reused', jti }
      consumed.reserve(jti, verified.claims.exp * 1000, nowMs)
      return verified
    },

    release(jti: string): void {
      consumed.release(jti)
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

/** `O_NOFOLLOW` is POSIX-only; the pre-open check covers the other platforms. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

/**
 * Read the key through a descriptor and prove it is the file we created.
 *
 * `lstat` first rejects a symlink or any non-file, including a Windows reparse
 * point where `O_NOFOLLOW` does not exist. The path is then opened once and
 * inspected with `fstat` on that descriptor; the device and inode must still be
 * the ones `lstat` saw, so a path swapped between the two calls is refused.
 * Mode repair uses `fchmod` on the same descriptor, so it cannot touch another
 * path either.
 *
 * `null` means "not a usable key"; the caller replaces it rather than reading
 * from a file another user controls.
 */
async function readSecret(path: string): Promise<Buffer | null> {
  let before: Awaited<ReturnType<typeof lstat>>
  try {
    before = await lstat(path)
  } catch {
    return null
  }
  if (!before.isFile() || before.isSymbolicLink()) return null
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, constants.O_RDONLY | NO_FOLLOW)
  } catch {
    return null
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) return null
    if (info.dev !== before.dev || info.ino !== before.ino) return null
    // A second name for the key file means someone else can read or replace
    // the same inode; refusing it rotates the key on the next start.
    if (info.nlink > 1) return null
    if (process.platform !== 'win32') {
      const uid = process.getuid?.()
      if (uid !== undefined && info.uid !== uid) return null
      if ((info.mode & 0o077) !== 0) await handle.chmod(0o600)
    }
    if (info.size !== SECRET_BYTES) return null
    const value = await handle.readFile()
    return value.byteLength === SECRET_BYTES ? value : null
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Create the state directory and make sure only this user can traverse it. */
async function ensurePrivateDirectory(directory: string): Promise<boolean> {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
  } catch {
    return false
  }
  if (process.platform === 'win32') return true
  try {
    const info = await stat(directory)
    if (!info.isDirectory()) return false
    if ((info.mode & 0o077) !== 0) await chmod(directory, 0o700)
    return true
  } catch {
    return false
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
 * present-but-unsafe or invalid file is replaced, because keeping it would
 * either make every token from this instance unverifiable or let another
 * writer forge them.
 */
export async function loadOrCreateSecret(
  path: string,
  random: (bytes: number) => Uint8Array = (bytes) => randomBytes(bytes),
): Promise<SecretLoadResult> {
  const existing = await readSecret(path)
  if (existing !== null) return { secret: existing, degraded: false }

  if (!(await ensurePrivateDirectory(dirname(path)))) {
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
