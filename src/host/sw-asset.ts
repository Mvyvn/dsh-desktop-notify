// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Load the built service worker on demand and hash it for ETag caching.
 *
 * The artifact is read lazily: a missing build is a self-check failure, not a
 * startup failure, so the rest of the plugin still works while a developer
 * has not run `npm run build` yet.
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { SwAsset, SwLoader } from './routes/sw.ts'

interface CachedAsset extends SwAsset {
  readonly mtimeMs: number
  readonly size: number
}

/** Create a loader for one worker path, cached by mtime and size. */
export function createSwAssetLoader(path: string): SwLoader {
  let cached: CachedAsset | undefined
  return async () => {
    let metadata: Awaited<ReturnType<typeof stat>>
    try {
      metadata = await stat(path)
    } catch {
      return null
    }
    if (
      cached !== undefined &&
      cached.mtimeMs === metadata.mtimeMs &&
      cached.size === metadata.size
    ) {
      return cached
    }
    let body: Buffer
    try {
      body = await readFile(path)
    } catch {
      return null
    }
    const etag = `"sha256-${createHash('sha256').update(body).digest('base64url')}"`
    cached = { body, etag, mtimeMs: metadata.mtimeMs, size: metadata.size }
    return cached
  }
}
