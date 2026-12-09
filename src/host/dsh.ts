// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The narrow host API this plugin consumes.
 *
 * DSH's Cordis context is larger than anything a notification plugin needs;
 * declaring the used surface here keeps the composition root honest and lets
 * tests pass a plain object. Runtime guards fail loudly at load, because a
 * half-bound plugin would silently stop delivering notifications.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** Admission policy a route declares. */
export type WebAuthPolicy = 'anonymous' | 'required' | 'deny'

/** Authentication inputs the webserver passes to a policy function. */
export interface WebAuthRequest {
  readonly headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
  readonly method?: string | undefined
  readonly url: URL
  readonly transport: 'http' | 'upgrade'
}

/** Fixed policy or a synchronous selector. */
export type WebAuthRule = WebAuthPolicy | ((request: WebAuthRequest) => WebAuthPolicy)

/** The authenticated Peer scope a required route receives. */
export interface PeerScope {
  readonly id: string
  readonly principal: { readonly kind: string }
  readonly signal?: AbortSignal | undefined
}

/** One named route as the webserver registers it. */
export interface WebRouteLike {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly auth?: WebAuthRule | undefined
  readonly handler: (
    req: IncomingMessage,
    res: ServerResponse,
    peer?: PeerScope,
  ) => void | Promise<void>
}

/** The webserver surface used by this plugin. */
export interface WebServerLike {
  register(route: WebRouteLike): () => void
  getOrigin(): string
}

/** A structured logger with pino argument order (`fields`, then `message`). */
export interface LoggerLike {
  debug(fields: Record<string, unknown>, message: string): void
  info(fields: Record<string, unknown>, message: string): void
  warn(fields: Record<string, unknown>, message: string): void
  error(fields: Record<string, unknown>, message: string): void
}

/** One application entry URL published by the web app. */
export interface EntryUrl {
  readonly label: string
  readonly url: string
  readonly open: boolean
}

/** The host context surface this plugin needs. */
export interface HostContext {
  readonly webServer: WebServerLike
  readonly logger: LoggerLike
  effect(execute: () => unknown, label?: string): () => void
  on(
    event: 'webserver/entry-url',
    listener: (baseUrl: string, entries: EntryUrl[]) => void,
  ): () => void
  on(event: 'session/event', listener: (session: unknown, event: unknown) => void): () => void
  on(event: 'subagent/end', listener: (info: unknown) => void): () => void
  /** Human question waterfall; a listener must return the next answerer's result. */
  on(
    event: 'user-questions/request',
    listener: (request: unknown, next: () => Promise<unknown>) => unknown,
    options?: boolean | { readonly prepend?: boolean; readonly global?: boolean },
  ): () => void
  on(
    event: 'webserver/request',
    listener: (
      req: IncomingMessage,
      res: ServerResponse,
      next: () => Promise<void>,
    ) => Promise<void> | void,
  ): () => void
  /** Register a Cordis service; the returned disposer withdraws it. */
  provide?(name: string, value: unknown): (() => void) | undefined
  /**
   * Emit a collection event on the web server's scope. The web app uses the
   * same event to collect entry URLs, so a plugin that activated after the
   * startup announcement can ask for a current credential instead of holding a
   * stale one or falling back to an unauthenticated origin.
   */
  emit?(event: 'webserver/entry-url', baseUrl: string, entries: EntryUrl[]): void
  get(name: string): unknown
}

const NOOP_LOGGER: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function loggerOf(value: unknown): LoggerLike {
  if (!isRecord(value)) return NOOP_LOGGER
  const candidate = value as Partial<LoggerLike>
  if (typeof candidate.info !== 'function' || typeof candidate.error !== 'function') {
    return NOOP_LOGGER
  }
  return {
    debug: typeof candidate.debug === 'function' ? candidate.debug.bind(value) : () => undefined,
    info: candidate.info.bind(value),
    warn: typeof candidate.warn === 'function' ? candidate.warn.bind(value) : () => undefined,
    error: candidate.error.bind(value),
  }
}

/**
 * Validate the Cordis context before any service is constructed.
 *
 * Only `webServer` is mandatory: it is the transport the plugin extends.
 * A missing logger degrades to a no-op instead of aborting the load, because
 * losing every notification over a logging detail is worse than losing logs.
 */
export function asHostContext(value: unknown): HostContext {
  if (!isRecord(value)) throw new Error('dsh-desktop-notify: plugin context missing')
  const webServer = value.webServer
  if (
    !isRecord(webServer) ||
    typeof webServer.register !== 'function' ||
    typeof webServer.getOrigin !== 'function'
  ) {
    throw new Error('dsh-desktop-notify: webServer service missing (inject "webServer")')
  }
  if (typeof value.effect !== 'function') {
    throw new Error('dsh-desktop-notify: plugin context has no effect()')
  }
  if (typeof value.on !== 'function' || typeof value.get !== 'function') {
    throw new Error('dsh-desktop-notify: plugin context is not a Cordis context')
  }
  const provide =
    typeof value.provide === 'function'
      ? (name: string, service: unknown): (() => void) | undefined =>
          (value.provide as (name: string, service: unknown) => (() => void) | undefined).call(
            value,
            name,
            service,
          )
      : undefined
  const emit =
    typeof value.emit === 'function'
      ? (event: 'webserver/entry-url', baseUrl: string, entries: EntryUrl[]): void => {
          ;(value.emit as (subject: unknown, event: string, ...args: unknown[]) => void).call(
            value,
            webServer,
            event,
            baseUrl,
            entries,
          )
        }
      : undefined
  return {
    webServer: webServer as unknown as WebServerLike,
    logger: loggerOf(value.logger),
    effect: (value.effect as HostContext['effect']).bind(value),
    on: (value.on as HostContext['on']).bind(value),
    ...(provide === undefined ? {} : { provide }),
    ...(emit === undefined ? {} : { emit }),
    get: (value.get as HostContext['get']).bind(value),
  }
}
