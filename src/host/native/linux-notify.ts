// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Linux native notifications over the D-Bus session bus.
 *
 * The backend speaks to `org.freedesktop.Notifications` directly: SASL
 * EXTERNAL against `$DBUS_SESSION_BUS_ADDRESS`, `Hello`, an `AddMatch` for
 * `ActionInvoked`, then one `Notify` per item. The activation URL stays inside
 * this process: the notification carries the fixed action key `default`, and
 * the URL is looked up by notification id when the signal arrives. Tokens are
 * therefore never written to the bus or to a log line.
 *
 * Bytes and socket access are split: the wire codec in `dbus-wire.ts` is pure,
 * and this file only drives a {@link DbusTransport} injected at construction.
 * Tests supply a fake transport, so the backend is exercised without a Linux
 * socket.
 */

import { connect as connectSocket, type Socket } from 'node:net'
import type { BackendResult, NotificationBackend, NotificationItem } from './backend.ts'
import {
  type DbusMessage,
  encodeMessage,
  MAX_FRAME_BYTES,
  parseSessionBusAddress,
  readFrame,
  type UnixBusAddress,
  type WireValue,
} from './dbus-wire.ts'

/** Name shown by the notification daemon as the sender. */
const APP_NAME = 'DSH'

/** Action key returned by `ActionInvoked` when the user activates the body. */
const DEFAULT_ACTION = 'default'

/** Label for the single notification action. */
const ACTION_LABEL = '打开'

/** Freedesktop sound name requested for every notification. */
const SOUND_NAME = 'message-new-instant'

/**
 * Hints ask the daemon for its system event sound.
 *
 * `sound-name` is the documented request; a server that does not implement it
 * falls back to its own behaviour, which is the platform default we want.
 */
function hintsOf(_item: NotificationItem): ReadonlyMap<string, WireValue> {
  return new Map<string, WireValue>([['sound-name', SOUND_NAME]])
}

/**
 * Resolve the session bus address with the v2 fallbacks.
 *
 * The environment is authoritative when present. A missing
 * `DBUS_SESSION_BUS_ADDRESS` is common under ssh, systemd user services, and
 * minimal containers; `XDG_RUNTIME_DIR/bus` and `/run/user/<uid>/bus` are the
 * conventional locations for the same per-user bus. `null` for `uid` disables
 * the process fallback when the caller already knows no user bus exists.
 */
export function resolveSessionBusAddress(
  env: NodeJS.ProcessEnv = process.env,
  uid: number | null | undefined = process.getuid?.(),
): string | undefined {
  const explicit = env.DBUS_SESSION_BUS_ADDRESS
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit
  const runtime = env.XDG_RUNTIME_DIR
  if (typeof runtime === 'string' && runtime.trim() !== '') {
    return `unix:path=${encodeURIComponent(`${runtime.replace(/\/+$/, '')}/bus`)}`
  }
  if (uid !== undefined && uid !== null) {
    return `unix:path=${encodeURIComponent(`/run/user/${uid}/bus`)}`
  }
  return undefined
}

const DBUS_DESTINATION = 'org.freedesktop.DBus'
const DBUS_PATH = '/org/freedesktop/DBus'
const DBUS_INTERFACE = 'org.freedesktop.DBus'
const NOTIFICATIONS_DESTINATION = 'org.freedesktop.Notifications'
const NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'
const NOTIFICATIONS_INTERFACE = 'org.freedesktop.Notifications'

const ACTION_INVOKED_RULE =
  "type='signal',sender='org.freedesktop.Notifications'," +
  "interface='org.freedesktop.Notifications',member='ActionInvoked'"

/** Connect, SASL, Hello, and AddMatch share this budget. */
const SETUP_TIMEOUT_MS = 2000

/** Every method call waits at most this long for its reply. */
const CALL_TIMEOUT_MS = 2000

/** Starting a transport socket is itself bounded. */
const CONNECT_TIMEOUT_MS = 2000

/** Concurrent unacknowledged calls; the notifier never has more than a few. */
const MAX_PENDING_CALLS = 32

/** Notification ids kept for click routing; older ids are forgotten. */
const MAX_TRACKED_NOTIFICATIONS = 16

/** Bytes accepted before a frame is parsed; two maximum frames plus slack. */
const MAX_INBOUND_BYTES = MAX_FRAME_BYTES * 2

/** Authentication responses cannot be larger than this. */
const MAX_AUTH_BYTES = 8 * 1024

/** Bounds the SASL line loop against a peer that only sends CRLFs. */
const MAX_AUTH_LINES = 16

/** Defensive cap for notification text crossing the D-Bus boundary. */
const MAX_TEXT_CODE_POINTS = 4096

/** One bidirectional byte stream to the bus. */
export interface DbusTransport {
  write(chunk: Buffer): void
  close(): void
  onData(listener: (chunk: Buffer) => void): void
  onClose(listener: (reason: string) => void): void
}

/** Opens the transport for a parsed address; injected by tests. */
export type DbusConnector = (address: UnixBusAddress) => DbusTransport | Promise<DbusTransport>

/** Construction options for {@link createLinuxDbusBackend}. */
export interface LinuxDbusBackendOptions {
  /** Raw `$DBUS_SESSION_BUS_ADDRESS` value; defaults to the process environment. */
  readonly address?: string | undefined
  /** Transport factory; defaults to a Unix socket. */
  readonly connect?: DbusConnector | undefined
  /** Receives the opaque activation URL of an accepted click. */
  readonly onActivate?: ((activationUrl: string) => void) | undefined
  /**
   * Receives a fixed failure code for an error the backend caught while
   * driving an injected callback. Must not throw; it exists so a bug in the
   * composition root cannot disappear without a trace.
   */
  readonly onError?: ((reason: string) => void) | undefined
}

/** A failure code safe to log or return; never derived from bus text. */
type FailureReason =
  | 'disposed'
  | 'no-address'
  | 'bus-unavailable'
  | 'connect-timeout'
  | 'connect-failed'
  | 'auth-rejected'
  | 'auth-too-large'
  | 'auth-too-many-lines'
  | 'setup-timeout'
  | 'hello-rejected'
  | 'match-rejected'
  | 'call-timeout'
  | 'bus-closed'
  | 'bus-busy'
  | 'protocol-error'
  | 'write-failed'
  | 'notify-rejected'
  | 'notify-invalid-reply'
  | 'notify-failed'
  | 'setup-failed'
  | 'stale-session'

class DbusCallError extends Error {
  readonly reason: FailureReason

  constructor(reason: FailureReason) {
    super(reason)
    this.name = 'DbusCallError'
    this.reason = reason
  }
}

interface PendingCall {
  readonly resolve: (message: DbusMessage) => void
  readonly reject: (error: DbusCallError) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** One method call; grouped so the call site stays within the parameter budget. */
interface CallSpec {
  readonly destination: string
  readonly path: string
  readonly interface: string
  readonly member: string
  readonly signature: string
  readonly body: readonly WireValue[]
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

interface AuthPhase {
  buffer: Buffer
  lines: number
  readonly deferred: Deferred<void>
}

type BackendState = 'idle' | 'connecting' | 'ready' | 'closed' | 'disposed'

/**
 * Create the Linux D-Bus notification backend.
 *
 * The returned object is inert until `probe()` is called: construction reads
 * the address but never touches the bus. A failed probe leaves the backend
 * closed, and a later `probe()` is allowed to try again; `show()` never
 * reconnects, so a bus that keeps dropping cannot produce a reconnect storm.
 */
export function createLinuxDbusBackend(options: LinuxDbusBackendOptions = {}): NotificationBackend {
  return new LinuxDbusBackend(options)
}

class LinuxDbusBackend implements NotificationBackend {
  readonly kind = 'linux-dbus' as const
  readonly #address: UnixBusAddress | null
  readonly #connect: DbusConnector
  readonly #onActivate: (activationUrl: string) => void
  readonly #onError: (reason: string) => void
  readonly #pending = new Map<number, PendingCall>()
  readonly #activations = new Map<number, string>()

  #state: BackendState = 'idle'
  #transport: DbusTransport | null = null
  #generation = 0
  #serial = 1
  #inbound: Buffer = Buffer.alloc(0)
  #auth: AuthPhase | null = null
  #setup: Promise<void> | null = null

  constructor(options: LinuxDbusBackendOptions) {
    this.#address = parseSessionBusAddress(options.address ?? resolveSessionBusAddress())
    this.#connect = options.connect ?? connectUnixTransport
    this.#onActivate = options.onActivate ?? (() => {})
    this.#onError = options.onError ?? (() => {})
  }

  async probe(): Promise<boolean> {
    if (this.#state === 'disposed' || this.#address === null) return false
    try {
      await this.#ensureReady()
      const reply = await this.#call({
        destination: NOTIFICATIONS_DESTINATION,
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: 'GetCapabilities',
        signature: '',
        body: [],
      })
      return reply.kind === 'method-return'
    } catch {
      return false
    }
  }

  async show(item: NotificationItem): Promise<BackendResult> {
    if (this.#state === 'disposed') return { ok: false, reason: 'disposed' }
    if (this.#state !== 'ready') {
      // A first show or a reconnect may still be connecting; both share one
      // setup promise, so a concurrent send waits for that bus instead of
      // failing with `bus-unavailable` and losing the notification.
      try {
        await this.#ensureReady()
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof DbusCallError ? error.reason : 'bus-unavailable',
        }
      }
    }
    if (this.#state !== 'ready') return { ok: false, reason: 'bus-unavailable' }

    let reply: DbusMessage
    try {
      reply = await this.#call({
        destination: NOTIFICATIONS_DESTINATION,
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: 'Notify',
        signature: 'susssasa{sv}i',
        body: [
          APP_NAME,
          0,
          item.iconPath ?? '',
          dbusText(item.title),
          dbusText(item.body),
          item.activationUrl === null ? [] : [DEFAULT_ACTION, ACTION_LABEL],
          hintsOf(item),
          -1,
        ],
      })
    } catch (error) {
      return { ok: false, reason: error instanceof DbusCallError ? error.reason : 'notify-failed' }
    }

    if (reply.kind !== 'method-return') return { ok: false, reason: 'notify-rejected' }
    const notificationId = reply.body[0]
    if (
      typeof notificationId !== 'number' ||
      !Number.isInteger(notificationId) ||
      notificationId < 0 ||
      notificationId > 0xffffffff
    ) {
      return { ok: false, reason: 'notify-invalid-reply' }
    }
    if (item.activationUrl !== null) {
      this.#rememberActivation(notificationId, item.activationUrl)
    }
    return { ok: true }
  }

  dispose(): Promise<void> {
    if (this.#state === 'disposed') return Promise.resolve()
    this.#state = 'disposed'
    this.#generation += 1
    this.#setup = null
    this.#inbound = Buffer.alloc(0)
    this.#activations.clear()

    const auth = this.#auth
    this.#auth = null
    auth?.deferred.reject(new DbusCallError('disposed'))
    this.#rejectPending('disposed')

    const transport = this.#transport
    this.#transport = null
    if (transport !== null) this.#closeTransport(transport)
    return Promise.resolve()
  }

  #ensureReady(): Promise<void> {
    if (this.#state === 'ready') return Promise.resolve()
    if (this.#setup !== null) return this.#setup
    if (this.#address === null) return Promise.reject(new DbusCallError('no-address'))

    this.#state = 'connecting'
    this.#generation += 1
    const generation = this.#generation
    const setup = this.#startSession(generation)
    this.#setup = setup
    setup.then(
      () => {
        if (this.#setup === setup) this.#setup = null
      },
      () => {
        if (this.#setup === setup) this.#setup = null
      },
    )
    return setup
  }

  async #startSession(generation: number): Promise<void> {
    const address = this.#address
    if (address === null) throw new DbusCallError('no-address')

    const transport = await this.#openTransport(address)
    if (generation !== this.#generation || this.#state === 'disposed') {
      this.#closeTransport(transport)
      throw new DbusCallError('stale-session')
    }

    this.#transport = transport
    const authDeferred = createDeferred<void>()
    this.#auth = { buffer: Buffer.alloc(0), lines: 0, deferred: authDeferred }
    const timer = setTimeout(() => this.#fail(generation, 'setup-timeout'), SETUP_TIMEOUT_MS)
    transport.onData((chunk) => this.#handleData(generation, chunk))
    // A transport that closed before the listeners were attached calls the
    // close listener synchronously; the auth deferral must already exist so
    // that path rejects instead of leaving the setup await pending.
    transport.onClose(() => this.#handleClose(generation))

    try {
      this.#writeAuthPreamble()
      await authDeferred.promise
      if (generation !== this.#generation) throw new DbusCallError('stale-session')

      const hello = await this.#call({
        destination: DBUS_DESTINATION,
        path: DBUS_PATH,
        interface: DBUS_INTERFACE,
        member: 'Hello',
        signature: '',
        body: [],
      })
      if (hello.kind !== 'method-return') throw new DbusCallError('hello-rejected')

      const match = await this.#call({
        destination: DBUS_DESTINATION,
        path: DBUS_PATH,
        interface: DBUS_INTERFACE,
        member: 'AddMatch',
        signature: 's',
        body: [ACTION_INVOKED_RULE],
      })
      if (match.kind !== 'method-return') throw new DbusCallError('match-rejected')

      if (generation !== this.#generation) throw new DbusCallError('stale-session')
      this.#state = 'ready'
    } catch (error) {
      const reason = error instanceof DbusCallError ? error.reason : 'setup-failed'
      this.#fail(generation, reason)
      throw error instanceof DbusCallError ? error : new DbusCallError('setup-failed')
    } finally {
      clearTimeout(timer)
    }
  }

  #openTransport(address: UnixBusAddress): Promise<DbusTransport> {
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new DbusCallError('connect-timeout'))
      }, CONNECT_TIMEOUT_MS)
      const settle = (action: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        action()
      }

      Promise.resolve()
        .then(() => this.#connect(address))
        .then(
          (transport) => {
            if (settled) {
              this.#closeTransport(transport)
              return
            }
            settle(() => resolve(transport))
          },
          () => settle(() => reject(new DbusCallError('connect-failed'))),
        )
    })
  }

  #writeAuthPreamble(): void {
    const transport = this.#transport
    if (transport === null) return
    const uid = process.getuid?.() ?? 0
    const token = Buffer.from(String(uid), 'ascii').toString('hex')
    const preamble = Buffer.concat([
      Buffer.from([0]),
      Buffer.from(`AUTH EXTERNAL ${token}\r\n`, 'ascii'),
    ])
    try {
      transport.write(preamble)
    } catch {
      this.#fail(this.#generation, 'write-failed')
    }
  }

  #writeAuthLine(line: string): void {
    const transport = this.#transport
    if (transport === null) return
    try {
      transport.write(Buffer.from(line, 'ascii'))
    } catch {
      this.#fail(this.#generation, 'write-failed')
    }
  }

  #handleData(generation: number, chunk: Buffer): void {
    if (generation !== this.#generation) return
    if (this.#auth !== null) {
      this.#consumeAuth(chunk)
      return
    }
    if (this.#state === 'closed' || this.#state === 'disposed') return
    this.#appendInbound(chunk)
  }

  #appendInbound(chunk: Buffer): void {
    if (this.#inbound.length + chunk.length > MAX_INBOUND_BYTES) {
      this.#fail(this.#generation, 'protocol-error')
      return
    }
    this.#inbound = Buffer.concat([this.#inbound, chunk])
    for (;;) {
      const frame = readFrame(this.#inbound)
      if (frame.kind === 'incomplete') return
      if (frame.kind === 'invalid') {
        this.#fail(this.#generation, 'protocol-error')
        return
      }
      this.#inbound = this.#inbound.subarray(frame.bytes)
      this.#handleMessage(frame.message)
      if (this.#transport === null) {
        // The handler may have closed the session; stop parsing a dead stream.
        return
      }
    }
  }

  #consumeAuth(chunk: Buffer): void {
    const auth = this.#auth
    if (auth === null) return
    if (auth.buffer.length + chunk.length > MAX_AUTH_BYTES) {
      this.#fail(this.#generation, 'auth-too-large')
      return
    }
    auth.buffer = Buffer.concat([auth.buffer, chunk])

    for (;;) {
      const end = auth.buffer.indexOf('\r\n')
      if (end < 0) return
      if (auth.lines >= MAX_AUTH_LINES) {
        this.#fail(this.#generation, 'auth-too-many-lines')
        return
      }
      auth.lines += 1
      const line = auth.buffer.subarray(0, end).toString('ascii')
      auth.buffer = auth.buffer.subarray(end + 2)

      if (line.startsWith('OK')) {
        this.#auth = null
        this.#writeAuthLine('BEGIN\r\n')
        const leftover = auth.buffer
        auth.buffer = Buffer.alloc(0)
        if (leftover.length > 0) this.#appendInbound(leftover)
        auth.deferred.resolve(undefined)
        return
      }
      if (line.startsWith('DATA')) {
        const uid = process.getuid?.() ?? 0
        const response = Buffer.from(String(uid), 'ascii').toString('hex')
        this.#writeAuthLine(`DATA ${response}\r\n`)
        continue
      }
      if (line.startsWith('REJECTED') || line.startsWith('ERROR')) {
        this.#fail(this.#generation, 'auth-rejected')
        return
      }
      // Other SASL lines (AGREE_UNIX_FD and similar) carry no state we use.
    }
  }

  #call(spec: CallSpec): Promise<DbusMessage> {
    const transport = this.#transport
    if (transport === null) return Promise.reject(new DbusCallError('bus-unavailable'))
    if (this.#pending.size >= MAX_PENDING_CALLS) {
      return Promise.reject(new DbusCallError('bus-busy'))
    }

    const serial = this.#allocateSerial()
    let frame: Buffer
    try {
      frame = encodeMessage({
        kind: 'method-call',
        serial,
        destination: spec.destination,
        path: spec.path,
        interface: spec.interface,
        member: spec.member,
        signature: spec.signature,
        body: spec.body,
      })
    } catch {
      return Promise.reject(new DbusCallError('write-failed'))
    }

    return new Promise<DbusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(serial)
        reject(new DbusCallError('call-timeout'))
      }, CALL_TIMEOUT_MS)
      this.#pending.set(serial, { resolve, reject, timer })
      try {
        transport.write(frame)
      } catch {
        this.#pending.delete(serial)
        clearTimeout(timer)
        reject(new DbusCallError('write-failed'))
      }
    })
  }

  #allocateSerial(): number {
    const serial = this.#serial
    this.#serial = serial >= 0xffffffff ? 1 : serial + 1
    return serial
  }

  #handleMessage(message: DbusMessage): void {
    if (message.kind === 'method-return' || message.kind === 'error') {
      const replySerial = message.replySerial
      if (replySerial === null) return
      const pending = this.#pending.get(replySerial)
      if (pending === undefined) return
      this.#pending.delete(replySerial)
      clearTimeout(pending.timer)
      pending.resolve(message)
      return
    }
    if (message.kind === 'signal') this.#handleSignal(message)
  }

  #handleSignal(message: DbusMessage): void {
    if (message.interface !== NOTIFICATIONS_INTERFACE) return
    if (message.member !== 'ActionInvoked') return
    if (message.signature !== 'us') return
    const notificationId = message.body[0]
    const action = message.body[1]
    if (
      typeof notificationId !== 'number' ||
      !Number.isInteger(notificationId) ||
      notificationId < 0 ||
      notificationId > 0xffffffff ||
      (action !== DEFAULT_ACTION && action !== ACTION_LABEL)
    ) {
      return
    }
    const activationUrl = this.#activations.get(notificationId)
    // An unknown id is ignored: the notification id is the only correlation
    // the daemon provides, and guessing would open a target the user did not
    // click.
    if (activationUrl === undefined) return
    this.#activations.delete(notificationId)
    try {
      this.#onActivate(activationUrl)
    } catch {
      this.#onError('activation-handler-failed')
    }
  }

  #rememberActivation(notificationId: number, activationUrl: string): void {
    if (this.#activations.size >= MAX_TRACKED_NOTIFICATIONS) {
      const oldest = this.#activations.keys().next()
      if (!oldest.done) this.#activations.delete(oldest.value)
    }
    this.#activations.set(notificationId, activationUrl)
  }

  #handleClose(generation: number): void {
    if (generation !== this.#generation) return
    this.#fail(generation, 'bus-closed')
  }

  #fail(generation: number, reason: FailureReason): void {
    if (generation !== this.#generation) return
    if (this.#state === 'closed' || this.#state === 'disposed') return
    this.#generation += 1
    this.#state = 'closed'
    this.#inbound = Buffer.alloc(0)

    const auth = this.#auth
    this.#auth = null
    auth?.deferred.reject(new DbusCallError(reason))

    const transport = this.#transport
    this.#transport = null
    this.#rejectPending(reason)
    if (transport !== null) this.#closeTransport(transport)
  }

  #closeTransport(transport: DbusTransport): void {
    try {
      transport.close()
    } catch {
      // The port contract says close must not throw; if an implementation
      // breaks it, the socket is already unusable and only reporting remains.
      this.#onError('transport-close-failed')
    }
  }

  #rejectPending(reason: FailureReason): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new DbusCallError(reason))
    }
    this.#pending.clear()
  }
}

function dbusText(value: string): string {
  const withoutNul = value.replaceAll('\u0000', '')
  const points = Array.from(withoutNul)
  if (points.length <= MAX_TEXT_CODE_POINTS) return withoutNul
  return points.slice(0, MAX_TEXT_CODE_POINTS).join('')
}

function connectUnixTransport(address: UnixBusAddress): Promise<DbusTransport> {
  // Linux abstract namespace sockets are addressed by a leading NUL byte.
  const socketPath = address.kind === 'abstract' ? `\u0000${address.name}` : address.name
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = connectSocket({ path: socketPath })
    const transport = new SocketTransport(socket)
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new DbusCallError('connect-timeout'))
    }, CONNECT_TIMEOUT_MS)

    socket.once('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.unref()
      resolve(transport)
    })
    socket.once('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new DbusCallError('connect-failed'))
    })
  })
}

class SocketTransport implements DbusTransport {
  readonly #socket: Socket
  readonly #dataListeners: Array<(chunk: Buffer) => void> = []
  readonly #closeListeners: Array<(reason: string) => void> = []
  #closed = false
  #closeReason = 'socket-closed'

  constructor(socket: Socket) {
    this.#socket = socket
    socket.on('data', (chunk: Buffer) => {
      for (const listener of this.#dataListeners) listener(chunk)
    })
    socket.on('error', () => this.#close('socket-error'))
    socket.on('close', () => this.#close('socket-closed'))
  }

  onData(listener: (chunk: Buffer) => void): void {
    if (this.#closed) return
    this.#dataListeners.push(listener)
  }

  onClose(listener: (reason: string) => void): void {
    if (this.#closed) {
      listener(this.#closeReason)
      return
    }
    this.#closeListeners.push(listener)
  }

  write(chunk: Buffer): void {
    if (this.#closed) throw new DbusCallError('bus-closed')
    this.#socket.write(chunk)
  }

  close(): void {
    this.#close('socket-closed')
  }

  #close(reason: string): void {
    if (this.#closed) return
    this.#closed = true
    this.#closeReason = reason
    this.#socket.destroy()
    for (const listener of this.#closeListeners) listener(reason)
    this.#closeListeners.length = 0
    this.#dataListeners.length = 0
  }
}
