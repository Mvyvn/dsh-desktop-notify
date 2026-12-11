// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Startup self-check.
 *
 * Checks are read-only local facts: no network probe, no notification. The
 * overall `ok` covers only checks whose failure would make notifications
 * wrong (version, key, route table, worker); missing optional capabilities are
 * reported as individual failures without failing the whole check.
 */

import type { SelfCheckItem, SelfCheckSnapshot } from '../shared/contract.ts'

/** Facts the checks read. */
export interface SelfCheckInput {
  readonly version: string
  readonly dshVersion: string
  readonly tokenDegraded: boolean
  readonly routeCount: number
  readonly expectedRoutes: number
  readonly swAsset: boolean
  readonly nativeBackend: string
  readonly nativeAvailable: boolean
  /** The platform setting observed by the probe, when the backend read one. */
  readonly nativeSetting?: string | null
  readonly entryUrl: boolean
}

const CRITICAL = new Set(['version', 'token-key', 'routes', 'service-worker'])

/** Build the snapshot from already-collected facts. */
export function buildSelfCheck(input: SelfCheckInput): SelfCheckSnapshot {
  const checks: SelfCheckItem[] = [
    { name: 'version', ok: input.version.length > 0, detail: input.version },
    {
      name: 'dsh-version',
      ok: input.dshVersion !== 'unknown',
      detail: input.dshVersion,
    },
    {
      name: 'token-key',
      ok: !input.tokenDegraded,
      ...(input.tokenDegraded ? { detail: 'degraded' } : {}),
    },
    {
      name: 'routes',
      ok: input.routeCount === input.expectedRoutes,
      detail: `${String(input.routeCount)}/${String(input.expectedRoutes)}`,
    },
    {
      name: 'service-worker',
      ok: input.swAsset,
      ...(input.swAsset ? {} : { detail: 'missing-build' }),
    },
    {
      name: 'native',
      ok: input.nativeBackend !== 'none' && input.nativeAvailable,
      detail: `${input.nativeBackend}:${input.nativeAvailable ? 'available' : 'unavailable'}${
        input.nativeSetting === undefined || input.nativeSetting === null
          ? ''
          : `:${input.nativeSetting}`
      }`,
    },
    {
      name: 'entry-url',
      ok: input.entryUrl,
      ...(input.entryUrl ? {} : { detail: 'not-captured' }),
    },
  ]
  return {
    ok: checks.every((check) => !CRITICAL.has(check.name) || check.ok),
    checks,
  }
}
