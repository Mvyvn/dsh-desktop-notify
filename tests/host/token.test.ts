// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { createHmac } from 'node:crypto'
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createTokenService,
  loadOrCreateSecret,
  type TokenClaims,
  tokenKeyPath,
} from '../../src/host/token.ts'
import type { ClickTarget } from '../../src/shared/target.ts'

const SECRET = new Uint8Array(32).fill(7)
const AUDIENCE = 'http://127.0.0.1:3080'
const NOW = 1_767_225_600_000

const deterministicRandom = (bytes: number): Uint8Array => new Uint8Array(bytes).fill(0xab)

function service(overrides: { audience?: string; ttlMs?: number; now?: () => number } = {}) {
  return createTokenService({
    secret: SECRET,
    audience: overrides.audience ?? AUDIENCE,
    ttlMs: overrides.ttlMs,
    now: overrides.now ?? (() => NOW),
    random: deterministicRandom,
  })
}

const targets: readonly ClickTarget[] = [
  { kind: 'none' },
  { kind: 'session', sessionId: 'session-a' },
  { kind: 'page', page: 'plugins' },
  { kind: 'url', url: 'https://example.com/a?b=c' },
]

function resign(payload: TokenClaims, secret: Uint8Array = SECRET): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(`ddn1.${body}`, 'utf8').digest('base64url')
  return `ddn1.${body}.${sig}`
}

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ddn-token-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('token service', () => {
  it('round-trips every target and keeps the claims', () => {
    const tokens = service()
    for (const target of targets) {
      const raw = tokens.issue(target)
      const result = tokens.verify(raw)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.target).toEqual(target)
      expect(result.claims.aud).toBe(AUDIENCE)
      expect(result.claims.k).toBe(target.kind)
      expect(result.claims.jti).toBe('abababababababab')
      expect(result.claims.exp - Math.floor(NOW / 1000)).toBe(24 * 60 * 60)
    }
  })

  it('rejects a tampered payload', () => {
    const tokens = service()
    const raw = tokens.issue(targets[1] as ClickTarget)
    const parts = raw.split('.')
    const body = parts[1] as string
    const tampered = `${parts[0]}.${body.slice(0, -1)}A.${parts[2]}`
    expect(tokens.verify(tampered)).toEqual({ ok: false, reason: 'token-invalid' })
  })

  it('rejects a tampered signature', () => {
    const tokens = service()
    const raw = tokens.issue(targets[1] as ClickTarget)
    const parts = raw.split('.')
    const sig = parts[2] as string
    expect(tokens.verify(`${parts[0]}.${parts[1]}.${sig.slice(0, -1)}B`)).toEqual({
      ok: false,
      reason: 'token-invalid',
    })
  })

  it('rejects a token minted for another audience', () => {
    const other = service({ audience: 'http://127.0.0.1:3999' })
    const raw = other.issue(targets[0] as ClickTarget)
    expect(service().verify(raw)).toEqual({
      ok: false,
      reason: 'token-invalid',
      jti: 'abababababababab',
    })
  })

  it('reports expiry separately from invalidity', () => {
    const token = service({ ttlMs: 1_000 }).issue(targets[1] as ClickTarget)
    const later = service({ now: () => NOW + 2_000 })
    expect(later.verify(token)).toEqual({
      ok: false,
      reason: 'token-expired',
      jti: 'abababababababab',
    })
  })

  it('rejects unknown versions, malformed shapes, and oversized input', () => {
    const tokens = service()
    const raw = tokens.issue(targets[0] as ClickTarget)
    const body = raw.split('.')[1] as string
    const sig = raw.split('.')[2] as string
    expect(tokens.verify(`ddn2.${body}.${sig}`)).toEqual({ ok: false, reason: 'token-invalid' })
    expect(tokens.verify('ddn1..')).toEqual({ ok: false, reason: 'token-invalid' })
    expect(tokens.verify('')).toEqual({ ok: false, reason: 'token-invalid' })
    expect(tokens.verify(`ddn1.${'a'.repeat(3_000)}.${sig}`)).toEqual({
      ok: false,
      reason: 'token-invalid',
    })
  })

  it('rejects a signed payload whose kind disagrees with its target', () => {
    const tokens = service()
    const raw = tokens.issue(targets[1] as ClickTarget)
    const claims = JSON.parse(
      Buffer.from(raw.split('.')[1] as string, 'base64url').toString('utf8'),
    ) as TokenClaims
    const forged = resign({ ...claims, k: 'url' })
    expect(tokens.verify(forged)).toEqual({
      ok: false,
      reason: 'target-invalid',
      jti: claims.jti,
    })
  })

  it('rejects a signed payload with an undecodable target', () => {
    const tokens = service()
    const raw = tokens.issue(targets[1] as ClickTarget)
    const claims = JSON.parse(
      Buffer.from(raw.split('.')[1] as string, 'base64url').toString('utf8'),
    ) as TokenClaims
    expect(tokens.verify(resign({ ...claims, t: 'page:unknown' }))).toEqual({
      ok: false,
      reason: 'target-invalid',
      jti: claims.jti,
    })
  })
})

describe('single-use tokens', () => {
  function counterService() {
    let issued = 0
    return createTokenService({
      secret: SECRET,
      audience: AUDIENCE,
      now: () => NOW,
      random: (bytes) => {
        issued += 1
        return new Uint8Array(bytes).fill(issued)
      },
    })
  }

  it('accepts one consume and rejects the replay', () => {
    const tokens = counterService()
    const raw = tokens.issue(targets[1] as ClickTarget)
    expect(tokens.consume(raw).ok).toBe(true)
    const replay = tokens.consume(raw)
    expect(replay).toMatchObject({ ok: false, reason: 'token-reused' })
  })

  it('refuses a replay after a restart when the journal survives', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ddn-consumed-'))
    try {
      const consumedPath = join(directory, 'consumed.jsonl')
      const before = createTokenService({
        secret: SECRET,
        audience: AUDIENCE,
        now: () => NOW,
        random: deterministicRandom,
        consumedPath,
      })
      const raw = before.issue(targets[1] as ClickTarget)
      expect(before.consume(raw).ok).toBe(true)
      const after = createTokenService({
        secret: SECRET,
        audience: AUDIENCE,
        now: () => NOW,
        random: deterministicRandom,
        consumedPath,
      })
      expect(after.consume(raw)).toMatchObject({ ok: false, reason: 'token-reused' })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('fails closed when the reservation journal is unusable', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ddn-consumed-'))
    try {
      const consumedPath = join(directory, 'consumed.jsonl')
      await writeFile(consumedPath, 'not-json\n')
      const tokens = createTokenService({
        secret: SECRET,
        audience: AUDIENCE,
        now: () => NOW,
        random: deterministicRandom,
        consumedPath,
      })
      const raw = tokens.issue(targets[1] as ClickTarget)
      expect(tokens.consume(raw)).toMatchObject({ ok: false, reason: 'token-store-failed' })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps verification stateless', () => {
    const tokens = counterService()
    const raw = tokens.issue(targets[1] as ClickTarget)
    expect(tokens.verify(raw).ok).toBe(true)
    expect(tokens.verify(raw).ok).toBe(true)
    expect(tokens.consume(raw).ok).toBe(true)
  })

  it('returns a reservation so a retry can still act', () => {
    const tokens = counterService()
    const raw = tokens.issue(targets[1] as ClickTarget)
    const first = tokens.consume(raw)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    tokens.release(first.claims.jti)
    expect(tokens.consume(raw).ok).toBe(true)
  })

  it('does not consume a token that failed verification', () => {
    const tokens = counterService()
    expect(tokens.consume('ddn1.bad.bad')).toEqual({ ok: false, reason: 'token-invalid' })
    const expired = service({ ttlMs: 1 }).issue(targets[0] as ClickTarget)
    expect(tokens.consume(expired)).toMatchObject({ ok: false, reason: 'token-expired' })
  })

  it('tracks separate tokens independently', () => {
    const tokens = counterService()
    const first = tokens.issue(targets[1] as ClickTarget)
    const second = tokens.issue(targets[1] as ClickTarget)
    expect(tokens.consume(first).ok).toBe(true)
    expect(tokens.consume(second).ok).toBe(true)
  })
})

describe('token key file', () => {
  it('creates one 32-byte key and reuses it across loads', async () => {
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    const first = await loadOrCreateSecret(path, deterministicRandom)
    expect(first.degraded).toBe(false)
    expect(first.secret.byteLength).toBe(32)
    const second = await loadOrCreateSecret(path, () => new Uint8Array(32).fill(1))
    expect(second.secret.equals(first.secret)).toBe(true)
    if (process.platform !== 'win32') {
      const mode = (await stat(path)).mode & 0o777
      expect(mode).toBe(0o600)
    }
    expect(await readdir(join(dir, 'state', 'dsh-desktop-notify'))).toEqual(['token.key'])
  })

  it('resolves one key when two loads race', async () => {
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    const [a, b] = await Promise.all([
      loadOrCreateSecret(path, () => new Uint8Array(32).fill(1)),
      loadOrCreateSecret(path, () => new Uint8Array(32).fill(2)),
    ])
    expect(a.secret.equals(b.secret)).toBe(true)
  })

  it('replaces an invalid key instead of making every token unverifiable', async () => {
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    await mkdir(join(dir, 'state', 'dsh-desktop-notify'), { recursive: true })
    await writeFile(path, 'short')
    const loaded = await loadOrCreateSecret(path, deterministicRandom)
    expect(loaded.degraded).toBe(false)
    expect(loaded.secret.byteLength).toBe(32)
    expect((await stat(path)).size).toBe(32)
  })

  it('repairs a loose key mode without rotating the key', async () => {
    if (process.platform === 'win32') return
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    await mkdir(join(dir, 'state', 'dsh-desktop-notify'), { recursive: true })
    const key = new Uint8Array(32).fill(9)
    await writeFile(path, key, { mode: 0o644 })
    await chmod(path, 0o644)
    const loaded = await loadOrCreateSecret(path, deterministicRandom)
    expect(loaded.secret.equals(Buffer.from(key))).toBe(true)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('replaces a symlinked key instead of reading through it', async () => {
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    await mkdir(join(dir, 'state', 'dsh-desktop-notify'), { recursive: true })
    const outside = join(dir, 'outside.key')
    const key = new Uint8Array(32).fill(9)
    await writeFile(outside, key, { mode: 0o600 })
    try {
      await symlink(outside, path)
    } catch {
      // Windows without Developer Mode cannot create a file symlink.
      return
    }
    const loaded = await loadOrCreateSecret(path, deterministicRandom)
    expect(loaded.degraded).toBe(false)
    expect(loaded.secret.equals(Buffer.from(key))).toBe(false)
    expect((await readFile(outside)).equals(Buffer.from(key))).toBe(true)
    expect((await lstat(path)).isSymbolicLink()).toBe(false)
    expect((await stat(path)).size).toBe(32)
  })

  it('replaces a multiply linked key', async () => {
    if (process.platform === 'win32') return
    const dir = await tempDir()
    const path = tokenKeyPath(dir)
    await mkdir(join(dir, 'state', 'dsh-desktop-notify'), { recursive: true })
    const outside = join(dir, 'shared.key')
    const key = new Uint8Array(32).fill(9)
    await writeFile(outside, key, { mode: 0o600 })
    await link(outside, path)
    expect((await stat(path)).nlink).toBe(2)
    const loaded = await loadOrCreateSecret(path, deterministicRandom)
    expect(loaded.degraded).toBe(false)
    expect(loaded.secret.equals(Buffer.from(key))).toBe(false)
    expect((await readFile(outside)).equals(Buffer.from(key))).toBe(true)
    expect((await stat(path)).nlink).toBe(1)
  })

  it('degrades instead of throwing when the state directory cannot be created', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'blocked')
    await writeFile(blocker, 'not a directory')
    const loaded = await loadOrCreateSecret(tokenKeyPath(blocker), deterministicRandom)
    expect(loaded.degraded).toBe(true)
    expect(loaded.reason).toBe('unwritable')
    expect(loaded.secret.byteLength).toBe(32)
  })
})
