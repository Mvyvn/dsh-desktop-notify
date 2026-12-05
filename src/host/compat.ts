// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** DSH version gate used by tests and the compatibility self-check. */

import { satisfies, valid } from 'semver'
import { SUPPORTED_DSH_RANGE } from '../shared/version.ts'

/**
 * Whether this runtime version is inside the published compatibility window.
 *
 * A prerelease is accepted only when the comparator names a prerelease of the
 * same version tuple, which is how semver keeps `0.2.3-rc.1` from being
 * silently treated as `0.2.3`.
 */
export function isSupportedDshVersion(version: string): boolean {
  const normalized = version.trim()
  if (valid(normalized) === null) return false
  return satisfies(normalized, SUPPORTED_DSH_RANGE)
}
