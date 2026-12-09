// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Persisted reservations of consumed capability-token ids.
 *
 * A token is single-use, and the signing key survives restarts, so an
 * in-memory reservation set protects only the current process: after a restart
 * the same click URL would verify again. This journal appends one record per
 * reservation or release and replays it on start, so a token clicked before a
 * restart is still refused afterwards. Expired records are dropped during the
 * replay, and the journal is rewritten when it outgrows the live set.
 *
 * Failure policy is fail-closed: a journal that cannot be read, and a write
 * that fails, refuse further reservations instead of silently reopening a
 * replay window. A crash can leave a partial last line, which the replay
 * discards because an interrupted append never wrote its newline; a malformed
 * complete line is corruption, not a crash artifact, and fails closed.
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

/** One reservation attempt's outcome. */
export type ReserveOutcome = 'reserved' | 'full' | 'unusable'

/** Options for a consumed-token store. */
export interface ConsumedStoreOptions {
  /** Journal path; omitted keeps reservations in memory only. */
  readonly path?: string
  readonly maxEntries?: number
  readonly now?: () => number
}

/** How many live reservations are kept before a new one is refused. */
export const MAX_RESERVED = 4096

/** Pruning runs on use at most this often. */
const PRUNE_INTERVAL_MS = 60_000

/** Rewrite the journal once it carries this many more lines than live entries. */
const COMPACT_MIN_LINES = 256

const JTI_PATTERN = /^[0-9a-f]{16}$/

interface ReservationRecord {
  readonly jti: string
  readonly expiresAtMs: number
  readonly release: boolean
}

/** Parse one journal line; `null` means the line is not a valid record. */
function parseRecord(line: string): ReservationRecord | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  const jti = record.j
  if (typeof jti !== 'string' || !JTI_PATTERN.test(jti)) return null
  if (record.r === 1) return { jti, expiresAtMs: 0, release: true }
  const expiresAtMs = record.e
  if (typeof expiresAtMs !== 'number' || !Number.isSafeInteger(expiresAtMs)) return null
  return { jti, expiresAtMs, release: false }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

let temporaryCounter = 0

/** Reservations, optionally journaled next to the signing key. */
export class ConsumedStore {
  private readonly entries = new Map<string, number>()
  private readonly path: string | undefined
  private readonly maxEntries: number
  private readonly now: () => number
  private nextPruneAt = 0
  private lines = 0
  private unusable = false

  constructor(options: ConsumedStoreOptions = {}) {
    this.path = options.path
    this.maxEntries = options.maxEntries ?? MAX_RESERVED
    this.now = options.now ?? Date.now
    if (this.path !== undefined) this.replay()
  }

  /** Whether a `jti` was already reserved in this or an earlier process. */
  has(jti: string): boolean {
    return this.entries.has(jti)
  }

  /** Number of live reservations. */
  get size(): number {
    return this.entries.size
  }

  /**
   * Persist a reservation before remembering it.
   *
   * `full` means the live set reached its bound with every entry still valid;
   * refusing the new token is the fail-closed answer, because evicting one
   * would let a replayed URL through. `unusable` means the journal could not be
   * read or written, which is also a refusal.
   */
  reserve(jti: string, expiresAtMs: number, nowMs: number): ReserveOutcome {
    if (this.unusable) return 'unusable'
    this.pruneOnCadence(nowMs)
    if (this.entries.size >= this.maxEntries) {
      this.prune(nowMs)
      if (this.entries.size >= this.maxEntries) return 'full'
    }
    if (!this.append({ jti, expiresAtMs, release: false })) {
      this.unusable = true
      return 'unusable'
    }
    this.entries.set(jti, expiresAtMs)
    this.compactIfNeeded()
    return 'reserved'
  }

  /** Return a reservation whose click produced no effect. */
  release(jti: string): void {
    if (!this.entries.delete(jti)) return
    if (this.path === undefined || this.unusable) return
    if (!this.append({ jti, expiresAtMs: 0, release: true })) this.unusable = true
    this.compactIfNeeded()
  }

  /** Replay the journal, dropping expired reservations and partial tail lines. */
  private replay(): void {
    let text: string
    try {
      text = readFileSync(this.path as string, 'utf8')
    } catch (error) {
      if (isMissing(error)) return
      this.unusable = true
      return
    }
    const lines = text.split('\n')
    // The final element is either the empty tail after a completed newline or
    // a partially written append; both carry no complete record.
    lines.pop()
    for (const line of lines) {
      if (line.trim() === '') continue
      const record = parseRecord(line)
      if (record === null) {
        this.unusable = true
        break
      }
      if (record.release) this.entries.delete(record.jti)
      else this.entries.set(record.jti, record.expiresAtMs)
      this.lines += 1
    }
    if (this.unusable) return
    this.prune(this.now())
    if (this.lines > Math.max(COMPACT_MIN_LINES, this.entries.size * 4)) {
      this.compact()
    }
  }

  private pruneOnCadence(nowMs: number): void {
    if (this.nextPruneAt === 0 || nowMs >= this.nextPruneAt) {
      this.prune(nowMs)
      this.nextPruneAt = nowMs + PRUNE_INTERVAL_MS
    }
  }

  private prune(nowMs: number): void {
    for (const [jti, expiresAtMs] of this.entries) {
      if (expiresAtMs <= nowMs) this.entries.delete(jti)
    }
  }

  /** Append one record with an fsync, so the refusal survives a power loss. */
  private append(record: ReservationRecord): boolean {
    const path = this.path
    if (path === undefined) return true
    const line = record.release
      ? JSON.stringify({ j: record.jti, r: 1 })
      : JSON.stringify({ j: record.jti, e: record.expiresAtMs })
    let handle: number | undefined
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      handle = openSync(path, 'a', 0o600)
      writeSync(handle, `${line}\n`, undefined, 'utf8')
      fsyncSync(handle)
      return true
    } catch {
      return false
    } finally {
      if (handle !== undefined) {
        try {
          closeSync(handle)
        } catch {
          // The append already reported success or failure; closing is best effort.
        }
      }
    }
  }

  /** Rewrite the journal as one line per live reservation. */
  private compact(): void {
    const path = this.path
    if (path === undefined) return
    const body =
      [...this.entries]
        .map(([jti, expiresAtMs]) => JSON.stringify({ j: jti, e: expiresAtMs }))
        .join('\n') + '\n'
    const temporary = `${path}.${process.pid}.${String(++temporaryCounter)}.tmp`
    try {
      writeFileSync(temporary, body, { mode: 0o600, flag: 'wx' })
      this.replace(temporary, path)
      this.lines = this.entries.size
    } catch {
      try {
        unlinkSync(temporary)
      } catch {
        // Nothing to clean up when the temporary file was never created.
      }
    }
  }

  private replace(temporary: string, path: string): void {
    try {
      renameSync(temporary, path)
      return
    } catch {
      // Windows can refuse to replace a file another handle is reading.
      unlinkSync(path)
      renameSync(temporary, path)
    }
  }

  private compactIfNeeded(): void {
    if (this.path === undefined || this.unusable) return
    this.lines += 1
    if (this.lines > Math.max(COMPACT_MIN_LINES, this.entries.size * 4)) this.compact()
  }
}

/** Journal path next to the signing key. */
export function consumedLogPath(home: string): string {
  return join(home, 'state', 'dsh-desktop-notify', 'consumed.jsonl')
}
