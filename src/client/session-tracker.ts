// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The session currently shown in the main view.
 *
 * DSH has no public "current session" service, but the main view retains its
 * session with the `mainView` source. Newer builds project those counts onto
 * each row of the session list (`byId[id].retainedBy`), so one list
 * subscription answers the question without allocating anything per session.
 *
 * Older builds expose the counts only through `sessions.retainInfo(id)`, whose
 * source lives until the client root is disposed. That path is kept as a
 * bounded fallback: it tracks at most a fixed number of the listed sessions,
 * because a per-session source per session ever listed would accumulate with
 * the catalog. When the service is absent the tracker reports `null`, which
 * only disables session-level silence; tab-level silence and delivery keep
 * working.
 */

import type { SessionListStateLike, SessionsLike, SnapshotStore } from './dsh-ctx.ts'

/** Inputs of the tracker. */
export interface SessionTrackerOptions {
  readonly sessions: SessionsLike | undefined
  readonly onChange: (sessionId: string | null) => void
}

/** The running tracker. */
export interface SessionTracker {
  current(): string | null
  dispose(): void
}

interface Entry {
  readonly store: SnapshotStore<{ readonly retainedBy?: Readonly<Record<string, number>> }>
  readonly unsubscribe: () => void
}

/** Upper bound for the per-id fallback, when the list has no `byId` rows. */
const MAX_FALLBACK_TRACKED = 256

/** Create the tracker; disposal removes every subscription it added. */
export function createSessionTracker(options: SessionTrackerOptions): SessionTracker {
  const sessions = options.sessions
  let currentId: string | null = null
  const entries = new Map<string, Entry>()
  let listUnsubscribe: (() => void) | undefined
  let disposed = false

  /** `mainView` retention of one id, from the list row or the fallback source. */
  const retentionOf = (id: string, state: SessionListStateLike): number => {
    const row = state.byId?.[id]
    if (row !== undefined) return row.retainedBy?.mainView ?? 0
    return entries.get(id)?.store.getSnapshot().retainedBy?.mainView ?? 0
  }

  const recompute = (): void => {
    if (disposed || sessions === undefined) return
    const state = sessions.list.getSnapshot()
    let next: string | null = null
    for (const id of state.ids) {
      if (retentionOf(id, state) > 0) {
        next = id
        break
      }
    }
    if (next === currentId) return
    currentId = next
    options.onChange(next)
  }

  const releaseEntries = (): void => {
    for (const entry of entries.values()) entry.unsubscribe()
    entries.clear()
  }

  const sync = (): void => {
    if (disposed || sessions === undefined) return
    const state = sessions.list.getSnapshot()
    if (state.byId !== undefined) {
      // The list row carries the counts; a per-id source would be allocated
      // for the lifetime of the DSH client root.
      releaseEntries()
      recompute()
      return
    }
    const ids = new Set(state.ids)
    for (const [id, entry] of entries) {
      if (ids.has(id)) continue
      entry.unsubscribe()
      entries.delete(id)
    }
    for (const id of ids) {
      if (entries.size >= MAX_FALLBACK_TRACKED) break
      if (entries.has(id)) continue
      try {
        const store = sessions.retainInfo(id)
        entries.set(id, { store, unsubscribe: store.subscribe(recompute) })
      } catch {
        // A session that disappeared between snapshot and subscription is not
        // an error; the next list snapshot will add it if it comes back.
      }
    }
    recompute()
  }

  if (sessions !== undefined) {
    listUnsubscribe = sessions.list.subscribe(sync)
    sync()
  }

  return {
    current: () => currentId,
    dispose() {
      if (disposed) return
      disposed = true
      listUnsubscribe?.()
      releaseEntries()
    },
  }
}
