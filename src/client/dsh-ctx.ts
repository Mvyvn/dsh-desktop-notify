// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The minimal DSH client context this plugin consumes.
 *
 * The browser half never imports DSH packages: the shell passes a Cordis
 * context and the fields below are the whole contract. Optional services
 * degrade individually, so a missing session store still leaves notifications
 * working.
 */

/** A readable, subscribable snapshot (the client store contract). */
export interface SnapshotStore<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** The session list and retention facts used to find the session on screen. */
export interface SessionsLike {
  readonly list: SnapshotStore<{ readonly ids: readonly string[] }>
  retainInfo(id: string): SnapshotStore<{ readonly retainedBy?: Readonly<Record<string, number>> }>
}

/** Navigation service that selects a session. */
export interface UiWorkspaceLike {
  openSession(sessionId: string): void
}

/** Client context surface. */
export interface ClientContext {
  effect(execute: () => unknown, label?: string): () => void
  get(name: string): unknown
  on(event: 'internal/service', listener: (name: string) => void): () => void
}

/** Read a named service from `ctx.get` or the context property. */
export function serviceOf<T>(ctx: ClientContext, name: string): T | undefined {
  const viaGet = ctx.get(name)
  if (viaGet !== undefined && viaGet !== null) return viaGet as T
  const viaProperty = (ctx as unknown as Record<string, unknown>)[name]
  return viaProperty === undefined || viaProperty === null ? undefined : (viaProperty as T)
}

/** Validate the Cordis client context before touching the DOM. */
export function asClientContext(value: unknown): ClientContext {
  if (typeof value !== 'object' || value === null) {
    throw new Error('dsh-desktop-notify: client context missing')
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.effect !== 'function' ||
    typeof record.get !== 'function' ||
    typeof record.on !== 'function'
  ) {
    throw new Error('dsh-desktop-notify: client context is not a Cordis context')
  }
  return value as unknown as ClientContext
}
