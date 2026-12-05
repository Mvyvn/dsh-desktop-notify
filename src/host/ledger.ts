// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The click ledger: one append-only JSONL file per plugin state directory.
 *
 * A row is diagnostic evidence, never a source of truth: writes are
 * best-effort, rotations are bounded, and no token, cookie, URL, or
 * notification body is ever stored. The in-memory tail powers `/status`.
 */

import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AckResult, ClickEntry, RecentClick } from '../shared/contract.ts'
import type { TargetKind } from '../shared/target.ts'

/** One stored click row. */
export interface ClickRecord {
  readonly clickId: string
  readonly entry: ClickEntry
  readonly result: AckResult
  readonly targetKind: TargetKind
  readonly pageId: string | null
  readonly atMs: number
}

/** Options of the ledger. */
export interface LedgerOptions {
  readonly path: string
  /** Rotate before a write would push the current file past this size. */
  readonly maxBytes?: number
  /** Number of rotated files kept beside the current one. */
  readonly rotations?: number
  /** Most recent rows exposed to `/status`. */
  readonly maxRecent?: number
}

const DEFAULT_MAX_BYTES = 1024 * 1024
const DEFAULT_ROTATIONS = 5
const DEFAULT_RECENT = 10

/** Bounded JSONL ledger. */
export class ClickLedger {
  private readonly path: string
  private readonly maxBytes: number
  private readonly rotations: number
  private readonly maxRecent: number
  private readonly recentRows: ClickRecord[] = []
  private ready: Promise<void> | undefined

  constructor(options: LedgerOptions) {
    this.path = options.path
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.rotations = options.rotations ?? DEFAULT_ROTATIONS
    this.maxRecent = options.maxRecent ?? DEFAULT_RECENT
  }

  /** Append one row; failure is swallowed because the click already happened. */
  async record(row: ClickRecord): Promise<boolean> {
    this.ready ??= mkdir(dirname(this.path), { recursive: true, mode: 0o700 }).then(
      () => undefined,
      () => undefined,
    )
    await this.ready
    this.recentRows.push(row)
    if (this.recentRows.length > this.maxRecent) this.recentRows.shift()
    try {
      await this.rotateIfNeeded()
      await appendFile(this.path, `${JSON.stringify(row)}\n`, { mode: 0o600 })
      return true
    } catch {
      return false
    }
  }

  /** Recent rows, oldest first. */
  recent(): readonly RecentClick[] {
    return this.recentRows.map((row) => ({
      clickId: row.clickId,
      entry: row.entry,
      result: row.result,
      targetKind: row.targetKind,
      pageId: row.pageId,
      atMs: row.atMs,
    }))
  }

  private async rotateIfNeeded(): Promise<void> {
    let size = 0
    try {
      size = (await stat(this.path)).size
    } catch {
      return
    }
    if (size < this.maxBytes) return
    for (let index = this.rotations; index >= 1; index -= 1) {
      const from = index === 1 ? this.path : `${this.path}.${String(index - 1)}`
      const to = `${this.path}.${String(index)}`
      await rename(from, to).catch(() => undefined)
    }
  }
}

/** Map free-form ack detail to a target kind without trusting its text. */
export function targetKindOfDetail(detail: string | undefined): TargetKind {
  return detail === 'session' || detail === 'page' || detail === 'url' ? detail : 'none'
}
