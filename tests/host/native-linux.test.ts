// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NotificationItem } from '../../src/host/native/backend.ts'
import {
  type DbusMessage,
  type DbusMessageKind,
  encodeMessage,
  type OutgoingMessage,
  parseSessionBusAddress,
  readFrame,
  type UnixBusAddress,
  type WireValue,
} from '../../src/host/native/dbus-wire.ts'
import {
  createLinuxDbusBackend,
  type DbusConnector,
  type DbusTransport,
  resolveSessionBusAddress,
} from '../../src/host/native/linux-notify.ts'

const BUS_ADDRESS = 'unix:path=/run/user/1000/bus'
const NOTIFICATIONS_INTERFACE = 'org.freedesktop.Notifications'
const NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'

const ITEM: NotificationItem = {
  deliveryId: 'd_0123456789abcdef',
  title: '回复已完成',
  body: '会话 A 的本轮回复已完成。',
  tag: 'turn-end',
  activationUrl: 'ddn1.capability-token-for-tests',
  iconPath: null,
  targetKind: 'session',
  createdAtMs: 1_700_000_000_000,
}

const HINTS = new Map<string, WireValue>([['sound-name', 'message-new-instant']])

function decodeFrame(buffer: Buffer): { message: DbusMessage; bytes: number } {
  const result = readFrame(buffer)
  if (result.kind !== 'message') {
    throw new Error(`expected one message, got ${result.kind}`)
  }
  return { message: result.message, bytes: result.bytes }
}

function encodeAndDecode(message: OutgoingMessage): DbusMessage {
  return decodeFrame(encodeMessage(message)).message
}

class FakeTransport implements DbusTransport {
  readonly writes: Buffer[] = []
  readonly frames: DbusMessage[] = []
  closed = false
  invalidReason: string | null = null

  #dataListeners: Array<(chunk: Buffer) => void> = []
  #closeListeners: Array<(reason: string) => void> = []
  #writeWaiters: Array<() => void> = []
  #frameWaiters: Array<() => void> = []
  #frameBuffer = Buffer.alloc(0)
  #beginSeen = false
  #replySerial = 1000

  write(chunk: Buffer): void {
    if (this.closed) throw new Error('transport closed')
    this.writes.push(Buffer.from(chunk))
    if (!this.#beginSeen) {
      if (chunk.toString('latin1').includes('BEGIN\r\n')) this.#beginSeen = true
      this.#notifyWrites()
      return
    }
    this.#frameBuffer = Buffer.concat([this.#frameBuffer, chunk])
    this.#drainFrames()
    this.#notifyWrites()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const listener of this.#closeListeners) listener('closed')
    this.#closeListeners = []
  }

  onData(listener: (chunk: Buffer) => void): void {
    if (this.closed) return
    this.#dataListeners.push(listener)
  }

  onClose(listener: (reason: string) => void): void {
    if (this.closed) {
      listener('closed')
      return
    }
    this.#closeListeners.push(listener)
  }

  emitData(chunk: Buffer): void {
    for (const listener of this.#dataListeners) listener(chunk)
  }

  emitClose(): void {
    this.close()
  }

  reply(call: DbusMessage, signature: string, body: readonly WireValue[]): void {
    this.emitData(
      encodeMessage({
        kind: 'method-return',
        serial: this.#nextReplySerial(),
        replySerial: call.serial,
        signature,
        body,
      }),
    )
  }

  replyError(call: DbusMessage, errorName: string, text: string): void {
    this.emitData(
      encodeMessage({
        kind: 'error',
        serial: this.#nextReplySerial(),
        replySerial: call.serial,
        errorName,
        signature: 's',
        body: [text],
      }),
    )
  }

  signal(
    interfaceName: string,
    member: string,
    signature: string,
    body: readonly WireValue[],
  ): void {
    this.emitData(
      encodeMessage({
        kind: 'signal',
        serial: this.#nextReplySerial(),
        path: NOTIFICATIONS_PATH,
        interface: interfaceName,
        member,
        signature,
        body,
      }),
    )
  }

  async waitForWrite(index: number): Promise<Buffer> {
    while (this.writes.length <= index) {
      await new Promise<void>((resolve) => this.#writeWaiters.push(resolve))
    }
    const write = this.writes[index]
    if (write === undefined) throw new Error('missing write')
    return write
  }

  async nextFrame(): Promise<DbusMessage> {
    while (this.frames.length === 0) {
      await new Promise<void>((resolve) => this.#frameWaiters.push(resolve))
    }
    const frame = this.frames.shift()
    if (frame === undefined) throw new Error('missing frame')
    return frame
  }

  #nextReplySerial(): number {
    this.#replySerial += 1
    return this.#replySerial
  }

  #drainFrames(): void {
    for (;;) {
      const result = readFrame(this.#frameBuffer)
      if (result.kind === 'incomplete') return
      if (result.kind === 'invalid') {
        this.invalidReason = result.reason
        return
      }
      this.#frameBuffer = this.#frameBuffer.subarray(result.bytes)
      this.frames.push(result.message)
      this.#notifyFrames()
    }
  }

  #notifyWrites(): void {
    const waiters = this.#writeWaiters
    this.#writeWaiters = []
    for (const waiter of waiters) waiter()
  }

  #notifyFrames(): void {
    const waiters = this.#frameWaiters
    this.#frameWaiters = []
    for (const waiter of waiters) waiter()
  }
}

interface Harness {
  readonly backend: ReturnType<typeof createLinuxDbusBackend>
  readonly fakes: FakeTransport[]
  readonly activations: string[]
  readonly addresses: UnixBusAddress[]
  readonly waiters: Array<() => void>
}

function createHarness(): Harness {
  const fakes: FakeTransport[] = []
  const activations: string[] = []
  const addresses: UnixBusAddress[] = []
  const waiters: Array<() => void> = []
  const connector: DbusConnector = (address) => {
    addresses.push(address)
    const fake = new FakeTransport()
    fakes.push(fake)
    for (const waiter of waiters.splice(0)) waiter()
    return fake
  }
  const backend = createLinuxDbusBackend({
    address: BUS_ADDRESS,
    connect: connector,
    onActivate: (url) => activations.push(url),
  })
  return { backend, fakes, activations, addresses, waiters }
}

async function fakeAt(h: Harness, index: number): Promise<FakeTransport> {
  while (h.fakes.length <= index) {
    await new Promise<void>((resolve) => h.waiters.push(resolve))
  }
  const fake = h.fakes[index]
  if (fake === undefined) throw new Error('missing transport')
  return fake
}

/** Answer SASL, Hello, and AddMatch on a fake that a probe just opened. */
async function pumpHandshake(fake: FakeTransport): Promise<void> {
  const auth = await fake.waitForWrite(0)
  expect(auth[0]).toBe(0)
  expect(auth.subarray(1).toString('ascii')).toMatch(/^AUTH EXTERNAL [0-9a-f]+\r\n$/)
  fake.emitData(Buffer.from('OK 0123456789abcdef\r\n'))

  const hello = await fake.nextFrame()
  expect(hello).toMatchObject({
    kind: 'method-call',
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'Hello',
    signature: '',
    body: [],
  })
  fake.reply(hello, 's', [':1.42'])

  const addMatch = await fake.nextFrame()
  expect(addMatch).toMatchObject({
    kind: 'method-call',
    destination: 'org.freedesktop.DBus',
    member: 'AddMatch',
    signature: 's',
  })
  expect(addMatch.body).toHaveLength(1)
  expect(String(addMatch.body[0])).toContain("member='ActionInvoked'")
  fake.reply(addMatch, '', [])
}

/** Complete a probe that is already in flight and return its result. */
async function finishProbe(
  fake: FakeTransport,
  probe: Promise<boolean>,
  capabilities: readonly WireValue[] = [],
): Promise<boolean> {
  await pumpHandshake(fake)
  const call = await fake.nextFrame()
  expect(call.member).toBe('GetCapabilities')
  fake.reply(call, 'as', [capabilities])
  return probe
}

async function openReady(h: Harness): Promise<FakeTransport> {
  const probe = h.backend.probe()
  const fake = await fakeAt(h, 0)
  await expect(finishProbe(fake, probe)).resolves.toBe(true)
  return fake
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('D-Bus session bus address', () => {
  it('parses unix:path, unix:abstract, and escaped values', () => {
    expect(parseSessionBusAddress('unix:path=/run/user/1000/bus')).toEqual({
      kind: 'path',
      name: '/run/user/1000/bus',
    })
    expect(parseSessionBusAddress('unix:abstract=/tmp/dbus-abc,guid=ff00')).toEqual({
      kind: 'abstract',
      name: '/tmp/dbus-abc',
    })
    expect(parseSessionBusAddress('unix:path=%2Frun%2Fuser%2F1000%2Fbus')).toEqual({
      kind: 'path',
      name: '/run/user/1000/bus',
    })
  })

  it('falls back to XDG_RUNTIME_DIR and then /run/user/<uid>', () => {
    expect(resolveSessionBusAddress({}, null)).toBeUndefined()
    expect(
      parseSessionBusAddress(resolveSessionBusAddress({ XDG_RUNTIME_DIR: '/run/user/7' }, 7)),
    ).toEqual({ kind: 'path', name: '/run/user/7/bus' })
    expect(parseSessionBusAddress(resolveSessionBusAddress({}, 1000))).toEqual({
      kind: 'path',
      name: '/run/user/1000/bus',
    })
    expect(
      resolveSessionBusAddress({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/explicit' }, 1000),
    ).toBe('unix:path=/tmp/explicit')
  })

  it('uses the first supported entry and skips other transports', () => {
    expect(parseSessionBusAddress('tcp:host=127.0.0.1,port=1234;unix:path=/tmp/bus')).toEqual({
      kind: 'path',
      name: '/tmp/bus',
    })
    expect(parseSessionBusAddress('unix:path=/tmp/a;unix:path=/tmp/b')).toEqual({
      kind: 'path',
      name: '/tmp/a',
    })
  })

  it('returns null for missing, empty, malformed, or unsupported addresses', () => {
    for (const raw of [
      undefined,
      '',
      'tcp:host=127.0.0.1,port=1234',
      'unix:abstract=',
      'unix:path=%',
      'unix:abstract=%00',
      'autolaunch:',
    ]) {
      expect(parseSessionBusAddress(raw), String(raw)).toBeNull()
    }
  })
})

describe('D-Bus wire codec', () => {
  // Hand-assembled from the D-Bus specification: a method return carrying the
  // string "ok", reply_serial 5, and the header field array at offset 16.
  const GOLDEN_RETURN = Buffer.from(
    '6c02000107000000010000000f000000' + '05017500050000000801670001730000' + '020000006f6b00',
    'hex',
  )

  // Same header, body signature "as" and one element "body".
  const GOLDEN_STRING_ARRAY_RETURN = Buffer.from(
    '6c0200010d0000000100000010000000' +
      '05017500050000000801670002617300' +
      '0900000004000000626f647900',
    'hex',
  )

  it('decodes a hand-assembled method return', () => {
    const { message, bytes } = decodeFrame(GOLDEN_RETURN)
    expect(bytes).toBe(GOLDEN_RETURN.length)
    expect(message).toMatchObject({
      kind: 'method-return',
      serial: 1,
      replySerial: 5,
      signature: 's',
      body: ['ok'],
    })
  })

  // A method call to /x with an extension header field (code 200) whose value
  // is the string "abc". Unknown fields must be skipped, not rejected.
  const GOLDEN_UNKNOWN_HEADER = Buffer.from(
    '6c01000100000000010000001c000000' +
      '01016f00020000002f7800' +
      '0000000000' +
      'c80173000300000061626300' +
      '00000000',
    'hex',
  )

  it('ignores an unknown header field with a valid value', () => {
    const { message } = decodeFrame(GOLDEN_UNKNOWN_HEADER)
    expect(message).toMatchObject({ kind: 'method-call', serial: 1, path: '/x' })
  })

  it('decodes a hand-assembled uint32-length string array', () => {
    const { message } = decodeFrame(GOLDEN_STRING_ARRAY_RETURN)
    expect(message.signature).toBe('as')
    expect(message.body).toEqual([['body']])
  })

  it('round-trips every message kind the backend exchanges', () => {
    const messages: OutgoingMessage[] = [
      {
        kind: 'method-call',
        serial: 1,
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'Hello',
        signature: '',
        body: [],
      },
      {
        kind: 'method-call',
        serial: 2,
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'AddMatch',
        signature: 's',
        body: ["type='signal'"],
      },
      {
        kind: 'method-return',
        serial: 3,
        replySerial: 2,
        signature: 'u',
        body: [42],
      },
      {
        kind: 'error',
        serial: 4,
        replySerial: 2,
        errorName: 'org.freedesktop.DBus.Error.ServiceUnknown',
        signature: 's',
        body: ['no such service'],
      },
      {
        kind: 'signal',
        serial: 5,
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: 'ActionInvoked',
        signature: 'us',
        body: [42, 'default'],
      },
    ]

    const kinds: DbusMessageKind[] = messages.map((message) => message.kind)
    messages.forEach((message, index) => {
      const decoded = encodeAndDecode(message)
      expect(decoded, kinds[index]).toMatchObject({
        kind: message.kind,
        serial: message.serial,
        signature: message.signature ?? '',
        body: message.body ?? [],
      })
    })
  })

  it('round-trips a Notify body with an empty hint dictionary as a map', () => {
    const frame = encodeMessage({
      kind: 'method-call',
      serial: 6,
      destination: NOTIFICATIONS_INTERFACE,
      path: NOTIFICATIONS_PATH,
      interface: NOTIFICATIONS_INTERFACE,
      member: 'Notify',
      signature: 'susssasa{sv}i',
      body: ['DSH', 0, '', 'title', 'body', ['default', '打开'], [], -1],
    })
    const { message } = decodeFrame(frame)
    expect(message.signature).toBe('susssasa{sv}i')
    expect(message.body).toEqual([
      'DSH',
      0,
      '',
      'title',
      'body',
      ['default', '打开'],
      new Map(),
      -1,
    ])
  })

  it('splits one stream at every byte boundary into incomplete then one message', () => {
    const frame = encodeMessage({
      kind: 'method-call',
      serial: 2,
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'AddMatch',
      signature: 's',
      body: ["type='signal'"],
    })
    for (let cut = 0; cut < frame.length; cut += 1) {
      expect(readFrame(frame.subarray(0, cut)), `cut=${cut}`).toEqual({ kind: 'incomplete' })
    }
    expect(decodeFrame(frame).message.serial).toBe(2)
  })

  it('consumes exactly one message from a concatenated stream', () => {
    const first = encodeMessage({
      kind: 'method-return',
      serial: 1,
      replySerial: 1,
      signature: 's',
      body: ['first'],
    })
    const second = encodeMessage({
      kind: 'signal',
      serial: 2,
      path: NOTIFICATIONS_PATH,
      interface: NOTIFICATIONS_INTERFACE,
      member: 'ActionInvoked',
      signature: 'us',
      body: [7, 'default'],
    })
    const stream = Buffer.concat([first, second])
    const one = readFrame(stream)
    expect(one.kind).toBe('message')
    if (one.kind !== 'message') throw new Error('unreachable')
    expect(one.bytes).toBe(first.length)
    expect(one.message.body).toEqual(['first'])
    const two = readFrame(stream.subarray(one.bytes))
    expect(two.kind).toBe('message')
    if (two.kind !== 'message') throw new Error('unreachable')
    expect(two.message.kind).toBe('signal')
    expect(two.message.body).toEqual([7, 'default'])
  })

  it('rejects big-endian and unknown-protocol frames', () => {
    const frame = encodeMessage({ kind: 'method-return', serial: 1, replySerial: 1 })
    const bigEndian = Buffer.from(frame)
    bigEndian[0] = 0x42
    expect(readFrame(bigEndian)).toEqual({ kind: 'invalid', reason: 'endianness' })
    const nextVersion = Buffer.from(frame)
    nextVersion[3] = 2
    expect(readFrame(nextVersion)).toEqual({ kind: 'invalid', reason: 'protocol-version' })
  })

  it('rejects declared header and body lengths above the caps before buffering', () => {
    const frame = Buffer.alloc(16)
    frame[0] = 0x6c
    frame[1] = 2
    frame[3] = 1
    frame.writeUInt32LE(1, 8)
    frame.writeUInt32LE(0xffffffff, 12)
    expect(readFrame(frame)).toEqual({ kind: 'invalid', reason: 'header-too-large' })

    frame.writeUInt32LE(0, 12)
    frame.writeUInt32LE(0x7fffffff, 4)
    expect(readFrame(frame)).toEqual({ kind: 'invalid', reason: 'body-too-large' })
  })

  it('rejects a string that runs past the message end', () => {
    const frame = encodeMessage({
      kind: 'method-return',
      serial: 1,
      replySerial: 1,
      signature: 's',
      body: ['x'],
    })
    const headerLength = frame.readUInt32LE(12)
    const bodyStart = 16 + headerLength + ((8 - ((16 + headerLength) % 8)) % 8)
    frame.writeUInt32LE(100, bodyStart)
    expect(readFrame(frame)).toEqual({ kind: 'invalid', reason: 'read past message end' })
  })

  it('rejects an array length above the cap', () => {
    const frame = encodeMessage({
      kind: 'method-return',
      serial: 1,
      replySerial: 1,
      signature: 'as',
      body: [['body']],
    })
    const headerLength = frame.readUInt32LE(12)
    const bodyStart = 16 + headerLength + ((8 - ((16 + headerLength) % 8)) % 8)
    frame.writeUInt32LE(0xfffff, bodyStart)
    expect(readFrame(frame)).toEqual({ kind: 'invalid', reason: 'array-too-large' })
  })

  it('rejects invalid UTF-8 and embedded NUL in a decoded string', () => {
    const invalidUtf8 = encodeMessage({
      kind: 'method-return',
      serial: 1,
      replySerial: 1,
      signature: 's',
      body: ['x'],
    })
    const headerLength = invalidUtf8.readUInt32LE(12)
    const bodyStart = 16 + headerLength + ((8 - ((16 + headerLength) % 8)) % 8)
    invalidUtf8[bodyStart + 4] = 0xff
    expect(readFrame(invalidUtf8)).toEqual({ kind: 'invalid', reason: 'string-utf8' })

    const embeddedNul = encodeMessage({
      kind: 'method-return',
      serial: 1,
      replySerial: 1,
      signature: 's',
      body: ['x'],
    })
    embeddedNul[bodyStart + 4] = 0
    expect(readFrame(embeddedNul)).toEqual({ kind: 'invalid', reason: 'string-nul' })
  })

  it('never throws on arbitrary bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 700 }), (bytes) => {
        const result = readFrame(Buffer.from(bytes))
        expect(['incomplete', 'invalid', 'message']).toContain(result.kind)
      }),
    )
  })

  it('encodes a non-empty hint dictionary as string variants', () => {
    const encoded = encodeMessage({
      kind: 'method-call',
      serial: 1,
      destination: NOTIFICATIONS_INTERFACE,
      path: NOTIFICATIONS_PATH,
      interface: NOTIFICATIONS_INTERFACE,
      member: 'Notify',
      signature: 'susssasa{sv}i',
      body: ['DSH', 0, '', 't', 'b', ['default', '打开'], new Map([['x', 'y']]), -1],
    })
    const decoded = decodeFrame(encoded)
    expect(decoded.message.body[6]).toEqual(new Map([['x', 'y']]))
  })

  it('rejects a variant value the codec cannot type', () => {
    expect(() =>
      encodeMessage({
        kind: 'method-call',
        serial: 1,
        destination: NOTIFICATIONS_INTERFACE,
        path: NOTIFICATIONS_PATH,
        interface: NOTIFICATIONS_INTERFACE,
        member: 'Notify',
        signature: 'susssasa{sv}i',
        body: ['DSH', 0, '', 't', 'b', ['default', '打开'], new Map([['x', [1]]]), -1],
      }),
    ).toThrow(RangeError)
  })
})

describe('Linux D-Bus backend', () => {
  it('returns false without an address and never opens a transport', async () => {
    let connects = 0
    const backend = createLinuxDbusBackend({
      address: '',
      connect: () => {
        connects += 1
        throw new Error('must not connect')
      },
    })
    await expect(backend.probe()).resolves.toBe(false)
    expect(connects).toBe(0)
    await expect(backend.show(ITEM)).resolves.toEqual({ ok: false, reason: 'no-address' })
  })

  it('returns false for an unsupported address without opening a transport', async () => {
    let connects = 0
    const backend = createLinuxDbusBackend({
      address: 'tcp:host=127.0.0.1,port=1234',
      connect: () => {
        connects += 1
        throw new Error('must not connect')
      },
    })
    await expect(backend.probe()).resolves.toBe(false)
    expect(connects).toBe(0)
  })

  it('returns false when the connector rejects', async () => {
    let seen: UnixBusAddress | undefined
    const backend = createLinuxDbusBackend({
      address: BUS_ADDRESS,
      connect: (address) => {
        seen = address
        throw new Error('connection refused')
      },
    })
    await expect(backend.probe()).resolves.toBe(false)
    expect(seen).toEqual({ kind: 'path', name: '/run/user/1000/bus' })
  })

  it('bounds a connector that never settles', async () => {
    vi.useFakeTimers()
    const backend = createLinuxDbusBackend({
      address: BUS_ADDRESS,
      connect: () => new Promise<DbusTransport>(() => {}),
    })
    const probe = backend.probe()
    await vi.advanceTimersByTimeAsync(2000)
    await expect(probe).resolves.toBe(false)
  })

  it('times out a SASL handshake that never answers', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    const probe = h.backend.probe()
    const fake = await fakeAt(h, 0)
    await fake.waitForWrite(0)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(probe).resolves.toBe(false)
    expect(fake.closed).toBe(true)
  })

  it('probes false when SASL rejects the external credentials', async () => {
    const h = createHarness()
    const probe = h.backend.probe()
    const fake = await fakeAt(h, 0)
    await fake.waitForWrite(0)
    fake.emitData(Buffer.from('REJECTED EXTERNAL\r\n'))
    await expect(probe).resolves.toBe(false)
    expect(fake.closed).toBe(true)
  })

  it('probes false when the connector returns an already closed transport', async () => {
    const fake = new FakeTransport()
    fake.close()
    const backend = createLinuxDbusBackend({
      address: BUS_ADDRESS,
      connect: () => fake,
    })
    await expect(backend.probe()).resolves.toBe(false)
  })

  it('probes true when the notification service answers GetCapabilities', async () => {
    const h = createHarness()
    await openReady(h)
    expect(h.addresses).toEqual([{ kind: 'path', name: '/run/user/1000/bus' }])
  })

  it('probes false when the notification service is unknown', async () => {
    const h = createHarness()
    const probe = h.backend.probe()
    const fake = await fakeAt(h, 0)
    await pumpHandshake(fake)
    const call = await fake.nextFrame()
    expect(call.member).toBe('GetCapabilities')
    fake.replyError(call, 'org.freedesktop.DBus.Error.ServiceUnknown', 'no service')
    await expect(probe).resolves.toBe(false)
  })

  it('probes false when the handshake sends a malformed frame', async () => {
    const h = createHarness()
    const probe = h.backend.probe()
    const fake = await fakeAt(h, 0)
    const auth = await fake.waitForWrite(0)
    expect(auth[0]).toBe(0)
    fake.emitData(Buffer.from('OK 0123456789abcdef\r\n'))
    fake.emitData(Buffer.from([0x42, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]))
    await expect(probe).resolves.toBe(false)
    expect(fake.closed).toBe(true)
  })

  it('sends Notify without the activation URL on the wire', async () => {
    const h = createHarness()
    const fake = await openReady(h)

    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    expect(notify).toMatchObject({
      kind: 'method-call',
      destination: NOTIFICATIONS_INTERFACE,
      path: NOTIFICATIONS_PATH,
      interface: NOTIFICATIONS_INTERFACE,
      member: 'Notify',
      signature: 'susssasa{sv}i',
    })
    expect(notify.body).toEqual([
      'DSH',
      0,
      '',
      ITEM.title,
      ITEM.body,
      ['default', '打开'],
      HINTS,
      -1,
    ])

    const written = Buffer.concat(fake.writes)
    expect(written.includes(Buffer.from(ITEM.activationUrl))).toBe(false)

    fake.reply(notify, 'u', [42])
    await expect(show).resolves.toEqual({ ok: true })
  })

  it('omits the action for an item with no click target', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show({ ...ITEM, activationUrl: null })
    const notify = await fake.nextFrame()
    expect(notify.body[5]).toEqual([])
    fake.reply(notify, 'u', [43])
    await expect(show).resolves.toEqual({ ok: true })
  })

  it('invokes the activation callback once for the default action', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    fake.reply(notify, 'u', [42])
    await expect(show).resolves.toEqual({ ok: true })

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [99, 'default'])
    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [42, 'other'])
    expect(h.activations).toEqual([])

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [42, 'default'])
    expect(h.activations).toEqual([ITEM.activationUrl])

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [42, 'default'])
    expect(h.activations).toEqual([ITEM.activationUrl])
  })

  it('reports a throwing activation handler and keeps reading the bus', async () => {
    const fake = new FakeTransport()
    const errors: string[] = []
    const backend = createLinuxDbusBackend({
      address: BUS_ADDRESS,
      connect: () => fake,
      onActivate: () => {
        throw new Error('handler bug')
      },
      onError: (reason) => errors.push(reason),
    })
    const probe = backend.probe()
    await pumpHandshake(fake)
    const capabilities = await fake.nextFrame()
    fake.reply(capabilities, 'as', [[]])
    await expect(probe).resolves.toBe(true)

    const show = backend.show(ITEM)
    const notify = await fake.nextFrame()
    fake.reply(notify, 'u', [5])
    await expect(show).resolves.toEqual({ ok: true })

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [5, 'default'])
    expect(errors).toEqual(['activation-handler-failed'])

    const next = backend.show(ITEM)
    const nextNotify = await fake.nextFrame()
    fake.reply(nextNotify, 'u', [6])
    await expect(next).resolves.toEqual({ ok: true })
  })

  it('ignores signals from other interfaces and malformed bodies', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    fake.reply(notify, 'u', [7])
    await expect(show).resolves.toEqual({ ok: true })

    fake.signal('org.example.Other', 'ActionInvoked', 'us', [7, 'default'])
    fake.signal(NOTIFICATIONS_INTERFACE, 'NotificationClosed', 'uu', [7, 2])
    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 's', ['default'])
    expect(h.activations).toEqual([])
  })

  it('times out a Notify call and reports a safe failure reason', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    const probe = h.backend.probe()
    const fake = await fakeAt(h, 0)
    await pumpHandshake(fake)
    const capabilities = await fake.nextFrame()
    fake.reply(capabilities, 'as', [[]])
    await expect(probe).resolves.toBe(true)

    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    expect(notify.member).toBe('Notify')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(show).resolves.toEqual({ ok: false, reason: 'call-timeout' })

    fake.reply(notify, 'u', [42])
    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [42, 'default'])
    expect(h.activations).toEqual([])
  })

  it('reports notify-rejected when the service returns an error message', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    fake.replyError(notify, 'org.freedesktop.Notifications.Error', 'denied')
    await expect(show).resolves.toEqual({ ok: false, reason: 'notify-rejected' })
  })

  it('reports notify-invalid-reply when the id is not a uint32', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    fake.reply(notify, 's', ['not-an-id'])
    await expect(show).resolves.toEqual({ ok: false, reason: 'notify-invalid-reply' })
  })

  it('strips NUL from notification text at the D-Bus boundary', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show({
      ...ITEM,
      title: 'a\u0000b',
      body: 'c\u0000d',
    })
    const notify = await fake.nextFrame()
    expect(notify.body[3]).toBe('ab')
    expect(notify.body[4]).toBe('cd')
    fake.reply(notify, 'u', [1])
    await expect(show).resolves.toEqual({ ok: true })
  })

  it('lets a second show wait for the in-flight connection instead of failing', async () => {
    const h = createHarness()
    const first = h.backend.show(ITEM)
    const second = h.backend.show({ ...ITEM, deliveryId: 'd_0000000000000002' })
    const fake = await fakeAt(h, 0)
    await pumpHandshake(fake)
    const one = await fake.nextFrame()
    const two = await fake.nextFrame()
    expect(one.member).toBe('Notify')
    expect(two.member).toBe('Notify')
    fake.reply(one, 'u', [1])
    fake.reply(two, 'u', [2])
    await expect(first).resolves.toEqual({ ok: true })
    await expect(second).resolves.toEqual({ ok: true })
    expect(h.addresses).toHaveLength(1)
  })

  it('routes concurrent notifications by reply serial and notification id', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const secondItem: NotificationItem = {
      ...ITEM,
      deliveryId: 'd_fedcba9876543210',
      activationUrl: 'ddn1.second-token',
    }
    const firstShow = h.backend.show(ITEM)
    const secondShow = h.backend.show(secondItem)
    const firstNotify = await fake.nextFrame()
    const secondNotify = await fake.nextFrame()
    expect(firstNotify.serial).not.toBe(secondNotify.serial)

    fake.reply(secondNotify, 'u', [8])
    fake.reply(firstNotify, 'u', [7])
    await expect(firstShow).resolves.toEqual({ ok: true })
    await expect(secondShow).resolves.toEqual({ ok: true })

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [8, 'default'])
    expect(h.activations).toEqual([secondItem.activationUrl])
  })

  it('forgets notification ids beyond the tracked bound', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const shows: Array<Promise<unknown>> = []
    for (let index = 0; index < 17; index += 1) {
      shows.push(
        h.backend.show({
          ...ITEM,
          deliveryId: `d_${String(index).padStart(16, '0')}`,
        }),
      )
    }
    for (let index = 0; index < 17; index += 1) {
      const notify = await fake.nextFrame()
      expect(notify.member).toBe('Notify')
      fake.reply(notify, 'u', [100 + index])
    }
    await Promise.all(shows)

    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [100, 'default'])
    expect(h.activations).toEqual([])
    fake.signal(NOTIFICATIONS_INTERFACE, 'ActionInvoked', 'us', [116, 'default'])
    expect(h.activations).toEqual([ITEM.activationUrl])
  })

  it('clears its timers on dispose', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    expect(notify.member).toBe('Notify')
    await h.backend.dispose()
    await expect(show).resolves.toEqual({ ok: false, reason: 'disposed' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('dispose is idempotent, rejects pending calls, and closes the transport', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const show = h.backend.show(ITEM)
    const notify = await fake.nextFrame()
    expect(notify.member).toBe('Notify')

    await h.backend.dispose()
    await h.backend.dispose()
    await expect(show).resolves.toEqual({ ok: false, reason: 'disposed' })
    expect(fake.closed).toBe(true)
    await expect(h.backend.probe()).resolves.toBe(false)
    expect(h.addresses).toHaveLength(1)
  })

  it('reconnects on the next show after a bus drop', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    fake.emitClose()

    const show = h.backend.show(ITEM)
    const retry = await fakeAt(h, 1)
    await pumpHandshake(retry)
    const notify = await retry.nextFrame()
    expect(notify.member).toBe('Notify')
    retry.reply(notify, 'u', [42])
    await expect(show).resolves.toEqual({ ok: true })
    expect(h.addresses).toHaveLength(2)
  })

  it('closes the session on a malformed frame and reconnects on the next show', async () => {
    const h = createHarness()
    const fake = await openReady(h)
    const hostile = Buffer.alloc(16)
    hostile[0] = 0x6c
    hostile[1] = 2
    hostile[3] = 1
    hostile.writeUInt32LE(1, 8)
    hostile.writeUInt32LE(0x7fffffff, 12)
    fake.emitData(hostile)

    const show = h.backend.show(ITEM)
    const retry = await fakeAt(h, 1)
    await pumpHandshake(retry)
    const notify = await retry.nextFrame()
    retry.reply(notify, 'u', [42])
    await expect(show).resolves.toEqual({ ok: true })
    expect(fake.closed).toBe(true)
    expect(h.addresses).toHaveLength(2)
  })
})
