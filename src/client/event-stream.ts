// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The page's delivery stream.
 *
 * `EventSource` cannot send `X-DDN-Client`, so the stream is a fetch with a
 * streaming reader and a small SSE parser. Reconnection is event-driven:
 * `online` and a visible tab retry at once, and a bounded backoff retries a
 * failed connection. A host shutdown is not a final state: the plugin may be
 * reloaded, so the page keeps retrying with a growing delay instead of staying
 * dead until the user reloads. There is no recurring poll.
 */

import type { Delivery, HelloData, NavigateCommand } from '../shared/contract.ts'
import { type ClickTarget, decodeTarget } from '../shared/target.ts'

/** One parsed SSE block. */
export interface SseMessage {
  readonly event: string
  readonly data: string
}

/**
 * Incremental SSE parser; `push` accepts arbitrary transport chunks.
 *
 * A block that carries only comments is a keepalive tick and is reported
 * through `onPing`; the host writes one every few seconds while the stream is
 * readable, which is what lets the page answer with a presence beat without a
 * timer of its own.
 */
export function createSseParser(
  onMessage: (message: SseMessage) => void,
  onPing?: () => void,
): {
  push(chunk: string): void
} {
  let buffer = ''
  return {
    push(chunk) {
      buffer += chunk.replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        emit(block, onMessage, onPing)
        boundary = buffer.indexOf('\n\n')
      }
    },
  }
}

function emit(block: string, onMessage: (message: SseMessage) => void, onPing?: () => void): void {
  let event = 'message'
  const data: string[] = []
  let comment = false
  for (const line of block.split('\n')) {
    if (line.length === 0) continue
    if (line.startsWith(':')) {
      comment = true
      continue
    }
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (data.length === 0) {
    if (comment) onPing?.()
    return
  }
  onMessage({ event, data: data.join('\n') })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isTarget(value: unknown): boolean {
  if (!isRecord(value)) return false
  switch (value.kind) {
    case 'none':
      return true
    case 'session':
      return (
        typeof value.sessionId === 'string' && decodeTarget(`session:${value.sessionId}`) !== null
      )
    case 'page':
      return value.page === 'plugins' || value.page === 'settings-plugins'
    case 'url':
      return (
        typeof value.url === 'string' &&
        decodeTarget(`url:${encodeURIComponent(value.url)}`) !== null
      )
    default:
      return false
  }
}

/** Narrow a wire delivery before it reaches the presentation layer. */
export function parseDelivery(value: unknown): Delivery | null {
  if (!isRecord(value)) return null
  if (
    typeof value.deliveryId !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.body !== 'string' ||
    typeof value.tag !== 'string' ||
    typeof value.deepLink !== 'string' ||
    typeof value.createdAtMs !== 'number' ||
    !Number.isFinite(value.createdAtMs) ||
    !isTarget(value.target)
  ) {
    return null
  }
  return {
    deliveryId: value.deliveryId,
    title: value.title,
    body: value.body,
    tag: value.tag,
    deepLink: value.deepLink,
    createdAtMs: value.createdAtMs,
    target: value.target as Delivery['target'],
  }
}

/** Narrow a navigate command; the target is the only navigable field. */
export function parseNavigate(value: unknown): NavigateCommand | null {
  if (!isRecord(value)) return null
  if (
    typeof value.clickId !== 'string' ||
    typeof value.deepLink !== 'string' ||
    typeof value.atMs !== 'number' ||
    !Number.isFinite(value.atMs) ||
    !isTarget(value.target)
  ) {
    return null
  }
  return {
    clickId: value.clickId,
    target: value.target as ClickTarget,
    deepLink: value.deepLink,
    atMs: value.atMs,
  }
}

/** Why the host ended the stream; anything unreadable is a replacement. */
function byeReason(data: string): 'replaced' | 'shutdown' {
  try {
    const parsed: unknown = JSON.parse(data)
    if (isRecord(parsed) && parsed.reason === 'shutdown') return 'shutdown'
  } catch {
    // A malformed bye is not a shutdown.
  }
  return 'replaced'
}

/** Options for one page's stream. */
export interface EventStreamOptions {
  readonly pageId: string
  readonly endpoint?: string
  readonly fetchImpl?: typeof fetch
  readonly document: Document
  readonly window: Window
  readonly onDelivery: (delivery: Delivery) => void
  readonly onNavigate?: (command: NavigateCommand) => void
  readonly onHello?: (hello: HelloData) => void
  /** A `bye` frame: `shutdown` means the host unloaded the plugin. */
  readonly onBye?: (reason: 'replaced' | 'shutdown') => void
  readonly onState?: (state: 'open' | 'closed') => void
  /** A keepalive comment arrived; the page answers with a presence beat. */
  readonly onPing?: () => void
  readonly retryDelayMs?: number
}

/**
 * Delays for reconnect attempts after a host shutdown. A reloaded plugin comes
 * back within a few seconds; the longer steps cover a real host restart without
 * turning a page into a poller.
 */
const SHUTDOWN_RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000] as const

/** The running stream. */
export interface EventStream {
  start(): void
  /** Rebuild the stream on the host's request; a no-op while one is running. */
  reconnect(): void
  dispose(): void
  readonly connected: boolean
}

/** Create (but do not start) the stream. */
export function createEventStream(options: EventStreamOptions): EventStream {
  const endpoint = options.endpoint ?? '/dnotify/events'
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const retryDelayMs = options.retryDelayMs ?? 3_000
  let controller: AbortController | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let listening = false
  let disposed = false
  let stopped = false
  let connecting = false
  let open = false
  let connectSeq = 0
  let failures = 0
  /** Consecutive shutdown-driven reconnects; resets once a stream opens. */
  let shutdownRetries = 0

  const clearRetry = (): void => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }

  const scheduleRetry = (): void => {
    if (disposed || stopped || retryTimer !== undefined) return
    const delay =
      shutdownRetries === 0
        ? retryDelayMs
        : (SHUTDOWN_RETRY_DELAYS_MS[
            Math.min(shutdownRetries, SHUTDOWN_RETRY_DELAYS_MS.length) - 1
          ] ?? retryDelayMs)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void connect()
    }, delay)
  }

  const handle = (message: SseMessage): void => {
    if (message.event === 'hello') {
      try {
        const hello = JSON.parse(message.data) as HelloData
        options.onHello?.(hello)
      } catch {
        // A malformed hello only costs diagnostics; the stream still works.
      }
      return
    }
    if (message.event === 'bye') {
      const reason = byeReason(message.data)
      if (reason === 'replaced') {
        // Another tab owns this page id now; reconnecting would fight it.
        stopped = true
        clearRetry()
      } else {
        // The host unloaded the plugin, not this page. Keep the stream
        // recoverable while backing off, so a reload reconnects on its own.
        stopped = false
        failures = 0
        shutdownRetries += 1
        scheduleRetry()
      }
      options.onBye?.(reason)
      return
    }
    if (message.event !== 'deliver' && message.event !== 'navigate') return
    // Real traffic proves the host is serving again; only then clear the
    // shutdown backoff. A bare `hello` does not, because a host can accept and
    // drop a connection without ever delivering anything.
    failures = 0
    shutdownRetries = 0
    let parsed: unknown
    try {
      parsed = JSON.parse(message.data)
    } catch {
      return
    }
    if (message.event === 'deliver') {
      const delivery = parseDelivery(parsed)
      if (delivery !== null) options.onDelivery(delivery)
      return
    }
    const command = parseNavigate(parsed)
    if (command !== null) options.onNavigate?.(command)
  }

  const connect = async (): Promise<void> => {
    if (disposed || connecting) return
    connecting = true
    stopped = false
    clearRetry()
    controller?.abort()
    const controllerForRun = new AbortController()
    controller = controllerForRun
    connectSeq += 1
    const url = `${endpoint}?pageId=${encodeURIComponent(options.pageId)}&seq=${String(connectSeq)}`
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { 'x-ddn-client': '1' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controllerForRun.signal,
      })
      if (!response.ok || response.body === null) {
        if (response.status === 401 || response.status === 403) stopped = true
        return
      }
      open = true
      options.onState?.('open')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      const parser = createSseParser(handle, options.onPing)
      while (!disposed && !stopped) {
        const { done, value } = await reader.read()
        if (done) break
        parser.push(decoder.decode(value, { stream: true }))
      }
    } catch {
      // Abort and network errors both land here; only a running, not-yet-
      // stopped stream retries.
    } finally {
      connecting = false
      if (open) {
        open = false
        options.onState?.('closed')
      }
      // Three single-shot retries cover an ordinary outage; after that only a
      // browser online event or a visible tab reconnects. A shutdown has its
      // own bounded backoff, because the plugin is expected to come back.
      if (!disposed && !stopped) {
        if (shutdownRetries > 0) {
          if (shutdownRetries < SHUTDOWN_RETRY_DELAYS_MS.length) scheduleRetry()
        } else if (failures < 3) {
          failures += 1
          scheduleRetry()
        }
      }
    }
  }

  const onOnline = (): void => {
    if (stopped) return
    failures = 0
    shutdownRetries = 0
    void connect()
  }
  const onVisibility = (): void => {
    if (options.document.visibilityState !== 'visible' || stopped) return
    failures = 0
    shutdownRetries = 0
    void connect()
  }

  const listen = (): void => {
    if (listening) return
    listening = true
    options.window.addEventListener('online', onOnline)
    options.document.addEventListener('visibilitychange', onVisibility)
  }

  return {
    start() {
      if (disposed) return
      listen()
      if (connecting || open) return
      void connect()
    },
    reconnect() {
      // Asked for by the host, which can see that this page holds no stream
      // long after the local retries are spent. A stream the host ended on
      // purpose (`bye: replaced`, 401) is not resurrected here.
      if (disposed || stopped || connecting || open) return
      shutdownRetries = 0
      void connect()
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearRetry()
      controller?.abort()
      options.window.removeEventListener('online', onOnline)
      options.document.removeEventListener('visibilitychange', onVisibility)
      listening = false
    },
    get connected() {
      return open
    },
  }
}
