// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Check the built browser artifacts against `perf-budget.json`.
 *
 * The client bundle is loaded by the DSH shell on every page load and the
 * service worker on every page that registers one, so their transfer size is
 * the budget that can be checked mechanically. The check reads the build
 * outputs in `lib/`.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const budget = JSON.parse(readFileSync(join(root, 'perf-budget.json'), 'utf8'))

/** Metric name in the budget file → built artifact. */
const ARTIFACTS = {
  client_js_gzip_kb: 'lib/client.js',
  sw_js_gzip_kb: 'lib/sw.js',
}

const failures = []
for (const [metric, relative] of Object.entries(ARTIFACTS)) {
  const spec = budget.metrics?.[metric]
  if (spec === undefined) {
    // A missing budget used to skip the artifact silently, so deleting the
    // metric disabled the check. Missing metrics are now a failure.
    failures.push(`${metric}: absent from perf-budget.json`)
    continue
  }
  let raw
  try {
    raw = readFileSync(join(root, relative))
  } catch {
    failures.push(`${relative}: missing (run npm run build first)`)
    continue
  }
  const kib = gzipSync(raw).length / 1024
  const within = kib <= spec.budget
  console.log(
    `${within ? 'PASS' : 'FAIL'} ${metric}: ${kib.toFixed(1)} KiB (budget ${spec.budget})`,
  )
  if (!within) failures.push(`${metric}: ${kib.toFixed(1)} KiB > ${spec.budget} KiB`)
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`perf-budget: ${failure}`)
  process.exit(1)
}
