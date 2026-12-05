// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The session currently shown in the main view.
 *
 * DSH has no public "current session" service, but the main view retains its
 * session with the `mainView` source, and `sessions.retainInfo(id)` exposes
 * those counts. This tracker subscribes to that public observable instead of
 * parsing storage or watching the DOM. When the service is absent the tracker
 * reports `null`, which only disables session-level silence — tab-level
 * silence and notification delivery keep working.
 */

import type { SessionsLike, SnapshotStore } from './dsh-ctx.ts'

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

/** Create the tracker; disposal removes every subscription it added. */
export function createSessionTracker(options: SessionTrackerOptions): SessionTracker {
  const sessions = options.sessions
  let currentId: string | null = null
  const entries = new Map<string, Entry>()
  let listUnsubscribe: (() => void) | undefined
  let disposed = false

  const recompute = (): void => {
    if (disposed || sessions === undefined) return
    let next: string | null = null
    for (const id of sessions.list.getSnapshot().ids) {
      const entry = entries.get(id)
      if (entry === undefined) continue
      const retained = entry.store.getSnapshot().retainedBy?.mainView ?? 0
      if (retained > 0) {
        next = id
        break
      }
    }
    if (next === currentId) return
    currentId = next
    options.onChange(next)
  }

  const sync = (): void => {
    if (disposed || sessions === undefined) return
    const ids = new Set(sessions.list.getSnapshot().ids)
    for (const [id, entry] of entries) {
      if (ids.has(id)) continue
      entry.unsubscribe()
      entries.delete(id)
    }
    for (const id of ids) {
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
      for (const entry of entries.values()) entry.unsubscribe()
      entries.clear()
    },
  }
}
