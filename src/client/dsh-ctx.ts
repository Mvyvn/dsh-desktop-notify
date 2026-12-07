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

/** The session list snapshot; newer DSH builds project retention onto each row. */
export interface SessionListStateLike {
  readonly ids: readonly string[]
  /** `ids` rows by id; `retainedBy` is absent when the row has no owner. */
  readonly byId?: Readonly<
    Record<string, { readonly retainedBy?: Readonly<Record<string, number>> } | undefined>
  >
}

/** The session list and retention facts used to find the session on screen. */
export interface SessionsLike {
  readonly list: SnapshotStore<SessionListStateLike>
  retainInfo(id: string): SnapshotStore<{ readonly retainedBy?: Readonly<Record<string, number>> }>
}

/** Navigation service that selects a session. */
export interface UiWorkspaceLike {
  openSession(sessionId: string): void
}

/** Registration metadata for one client slot entry. */
export interface SlotRegisterOptions {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly label?: string | (() => string)
  readonly locale?: string
}

/** The slice of the client slot service this plugin registers into. */
export interface SlotsLike {
  inject(key: string, callback: () => unknown): unknown
  register(options: SlotRegisterOptions, component: unknown): unknown
}

/** One accepted settings snapshot. */
export interface ConfigFormSnapshotLike {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value?: Readonly<Record<string, unknown>>
  readonly revision?: number
  readonly writable: boolean
}

/** The config form this plugin reads and writes. */
export interface ConfigFormLike {
  /** Stable identity when the shell exposes one. */
  readonly namespace?: string
  readonly id?: string
  readonly name?: string
  getSnapshot(): ConfigFormSnapshotLike
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
}

/** The client settings service face. */
export interface ConfigFormsLike {
  get(id: string): ConfigFormLike
}

/** Client context surface. */
export interface ClientContext {
  effect(execute: () => unknown, label?: string): () => void
  get(name: string): unknown
  on(event: 'internal/service', listener: (name: string) => void): () => void
  readonly slots?: SlotsLike
  readonly configForms?: ConfigFormsLike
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
