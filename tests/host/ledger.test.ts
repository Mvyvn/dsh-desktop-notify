// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ClickLedger, type ClickRecord, targetKindOfDetail } from '../../src/host/ledger.ts'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ddn-ledger-'))
  dirs.push(dir)
  return dir
}

function row(n: number): ClickRecord {
  return {
    clickId: `c_${String(n).padStart(16, '0')}`,
    entry: 'browser-sw',
    result: 'navigated',
    targetKind: 'session',
    pageId: null,
    atMs: n,
  }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('ClickLedger', () => {
  it('appends rows and keeps only the recent tail in memory', async () => {
    const dir = await tempDir()
    const ledger = new ClickLedger({ path: join(dir, 'clicks.jsonl'), maxRecent: 3 })
    for (let n = 1; n <= 5; n += 1) expect(await ledger.record(row(n))).toBe(true)
    expect(ledger.recent().map((item) => item.atMs)).toEqual([3, 4, 5])
    const lines = (await readFile(join(dir, 'clicks.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(5)
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      result: 'navigated',
      targetKind: 'session',
    })
  })

  it('rotates before the current file grows past the ceiling', async () => {
    const dir = await tempDir()
    const ledger = new ClickLedger({
      path: join(dir, 'clicks.jsonl'),
      maxBytes: 180,
      rotations: 2,
      maxRecent: 100,
    })
    for (let n = 1; n <= 12; n += 1) await ledger.record(row(n))
    const files = await readdir(dir)
    expect(files).toContain('clicks.jsonl')
    expect(files).toContain('clicks.jsonl.1')
    expect(files).toContain('clicks.jsonl.2')
  })

  it('keeps the in-memory tail when the file cannot be written', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, 'x')
    const ledger = new ClickLedger({ path: join(blocker, 'clicks.jsonl') })
    expect(await ledger.record(row(1))).toBe(false)
    expect(ledger.recent()).toHaveLength(1)
  })

  it('maps only known ack details to a target kind', () => {
    expect(targetKindOfDetail('session')).toBe('session')
    expect(targetKindOfDetail('page')).toBe('page')
    expect(targetKindOfDetail('url')).toBe('url')
    expect(targetKindOfDetail('not-ready')).toBe('none')
    expect(targetKindOfDetail(undefined)).toBe('none')
  })
})
