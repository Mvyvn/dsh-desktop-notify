// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The D-Bus wire subset this plugin speaks, plus the session-bus address rules.
 *
 * Scope is deliberately small: little-endian method calls, method returns,
 * errors, and signals, with the basic types and arrays that
 * `org.freedesktop.Notifications` exchanges. Variants are written only inside
 * header fields, and a dictionary is written only where the Notify call
 * requires an (empty) `a{sv}`; a received dictionary is decoded back into a
 * map. Everything else is rejected as an invalid frame instead of being
 * guessed at.
 *
 * Field facts come from the D-Bus specification, message format: the fixed
 * header is 16 bytes, the header field array follows at offset 16, the body
 * starts on the next 8-byte boundary, and every value is aligned to its own
 * type boundary.
 */

import { isUtf8 } from 'node:buffer'

/** Endianness marker for little-endian messages. */
const LITTLE_ENDIAN = 0x6c

/** Protocol version every supported bus speaks. */
const PROTOCOL_VERSION = 1

/** Upper bound for one complete message; a bus that exceeds it is not trusted. */
export const MAX_FRAME_BYTES = 1024 * 1024

/** Upper bound for the header field array of one message. */
const MAX_HEADER_BYTES = 64 * 1024

/** Upper bound for the body of one message. */
const MAX_BODY_BYTES = 256 * 1024

/** Upper bound for one D-Bus string, in UTF-8 bytes. */
const MAX_STRING_BYTES = 64 * 1024

/** Upper bound for one array payload, in bytes. */
const MAX_ARRAY_BYTES = 256 * 1024

/** Upper bound for nested arrays and variants, counted while decoding. */
const MAX_DEPTH = 8

/** Longest address string accepted from the environment. */
const MAX_ADDRESS_LENGTH = 4096

/** Most address entries considered from one environment value. */
const MAX_ADDRESS_ENTRIES = 8

/** Primitive value a message body may carry. Dictionaries decode to a map. */
export type WireValue =
  | string
  | number
  | boolean
  | readonly WireValue[]
  | ReadonlyMap<string, WireValue>

/** The four message kinds this codec understands. */
export type DbusMessageKind = 'method-call' | 'method-return' | 'error' | 'signal'

/** One decoded message; fields absent from the header are `null`. */
export interface DbusMessage {
  readonly kind: DbusMessageKind
  readonly flags: number
  readonly serial: number
  readonly replySerial: number | null
  readonly errorName: string | null
  readonly path: string | null
  readonly interface: string | null
  readonly member: string | null
  readonly sender: string | null
  readonly destination: string | null
  readonly signature: string
  readonly body: readonly WireValue[]
}

/** A message to encode. Fields not required by the kind are omitted. */
export interface OutgoingMessage {
  readonly kind: DbusMessageKind
  readonly serial: number
  readonly flags?: number
  readonly replySerial?: number
  readonly errorName?: string
  readonly path?: string
  readonly interface?: string
  readonly member?: string
  readonly sender?: string
  readonly destination?: string
  readonly signature?: string
  readonly body?: readonly WireValue[]
}

/** A parsed `unix:` session-bus address. */
export interface UnixBusAddress {
  readonly kind: 'path' | 'abstract'
  readonly name: string
}

/** Result of reading one frame from a byte stream. */
export type FrameRead =
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'message'; readonly message: DbusMessage; readonly bytes: number }

const MESSAGE_TYPE_CODE: Record<DbusMessageKind, number> = {
  'method-call': 1,
  'method-return': 2,
  error: 3,
  signal: 4,
}

const KIND_BY_TYPE_CODE: Readonly<Record<number, DbusMessageKind>> = {
  1: 'method-call',
  2: 'method-return',
  3: 'error',
  4: 'signal',
}

/** Header field code to declared variant type; the type is fixed by the spec. */
const HEADER_FIELD_TYPE: Readonly<Record<number, string>> = {
  1: 'o', // PATH
  2: 's', // INTERFACE
  3: 's', // MEMBER
  4: 's', // ERROR_NAME
  5: 'u', // REPLY_SERIAL
  6: 's', // DESTINATION
  7: 's', // SENDER
  8: 'g', // SIGNATURE
  9: 'u', // UNIX_FDS
}

interface HeaderField {
  readonly code: number
  readonly type: string
  readonly value: WireValue
}

class WireError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WireError'
  }
}

class WireWriter {
  #buffer = Buffer.alloc(256)
  #length = 0

  get length(): number {
    return this.#length
  }

  align(alignment: number): void {
    const padding = (alignment - (this.#length % alignment)) % alignment
    if (padding === 0) return
    this.#ensure(padding)
    this.#buffer.fill(0, this.#length, this.#length + padding)
    this.#length += padding
  }

  u8(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new RangeError('uint8 value out of range')
    }
    this.#ensure(1)
    this.#buffer.writeUInt8(value, this.#length)
    this.#length += 1
  }

  u32(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError('uint32 value out of range')
    }
    this.#ensure(4)
    this.#buffer.writeUInt32LE(value, this.#length)
    this.#length += 4
  }

  i32(value: number): void {
    if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
      throw new RangeError('int32 value out of range')
    }
    this.#ensure(4)
    this.#buffer.writeInt32LE(value, this.#length)
    this.#length += 4
  }

  bytes(value: Buffer): void {
    this.#ensure(value.length)
    value.copy(this.#buffer, this.#length)
    this.#length += value.length
  }

  patchU32(offset: number, value: number): void {
    if (offset < 0 || offset + 4 > this.#length) throw new RangeError('patch offset out of bounds')
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError('uint32 value out of range')
    }
    this.#buffer.writeUInt32LE(value, offset)
  }

  finish(): Buffer {
    return this.#buffer.subarray(0, this.#length)
  }

  #ensure(count: number): void {
    const needed = this.#length + count
    if (needed > MAX_FRAME_BYTES) throw new RangeError('message exceeds MAX_FRAME_BYTES')
    if (needed <= this.#buffer.length) return
    let capacity = this.#buffer.length
    while (capacity < needed) capacity *= 2
    const next = Buffer.alloc(Math.min(capacity, MAX_FRAME_BYTES))
    this.#buffer.copy(next, 0, 0, this.#length)
    this.#buffer = next
  }
}

class WireReader {
  readonly #buffer: Buffer
  #offset: number

  constructor(buffer: Buffer, offset = 0) {
    this.#buffer = buffer
    this.#offset = offset
  }

  get offset(): number {
    return this.#offset
  }

  align(alignment: number): void {
    const padding = (alignment - (this.#offset % alignment)) % alignment
    this.#advance(padding)
  }

  u8(): number {
    this.#require(1)
    const value = this.#buffer.readUInt8(this.#offset)
    this.#offset += 1
    return value
  }

  u32(): number {
    this.#require(4)
    const value = this.#buffer.readUInt32LE(this.#offset)
    this.#offset += 4
    return value
  }

  i32(): number {
    this.#require(4)
    const value = this.#buffer.readInt32LE(this.#offset)
    this.#offset += 4
    return value
  }

  bytes(length: number): Buffer {
    this.#require(length)
    const value = this.#buffer.subarray(this.#offset, this.#offset + length)
    this.#offset += length
    return value
  }

  #require(length: number): void {
    if (!Number.isInteger(length) || length < 0) throw new WireError('negative length')
    if (this.#offset + length > this.#buffer.length) throw new WireError('read past message end')
  }

  #advance(length: number): void {
    this.#require(length)
    this.#offset += length
  }
}

/**
 * Parse `$DBUS_SESSION_BUS_ADDRESS` and return the first supported `unix:`
 * entry. `null` means "this implementation cannot connect", never a throw:
 * the value comes from the environment and may be arbitrary.
 *
 * Other transports (`tcp:`, `nonce-tcp:`, `launchd:`, `autolaunch:`) are
 * unsupported by design; there is no fallback to `XDG_RUNTIME_DIR` because a
 * missing address means the caller is not inside a session bus.
 */
export function parseSessionBusAddress(raw: string | undefined): UnixBusAddress | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_ADDRESS_LENGTH) return null
  const entries = raw.split(';', MAX_ADDRESS_ENTRIES)
  for (const entry of entries) {
    if (!entry.startsWith('unix:')) continue
    let path: string | null = null
    let abstract: string | null = null
    for (const parameter of entry.slice('unix:'.length).split(',')) {
      const equals = parameter.indexOf('=')
      if (equals < 1) continue
      const key = parameter.slice(0, equals)
      if (key !== 'path' && key !== 'abstract') continue
      const value = decodeAddressValue(parameter.slice(equals + 1))
      if (value === null || value.length === 0) continue
      if (key === 'path') path = value
      else abstract = value
    }
    if (path !== null) return { kind: 'path', name: path }
    if (abstract !== null) return { kind: 'abstract', name: abstract }
  }
  return null
}

function decodeAddressValue(raw: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  // A NUL cannot appear in a socket path; for an abstract name the transport
  // adds the leading NUL itself.
  return decoded.includes('\u0000') ? null : decoded
}

/**
 * Read the first message from `buffer`.
 *
 * The declared lengths are checked before the frame is waited for, so a
 * hostile peer cannot make the caller buffer an unbounded amount of data.
 * `incomplete` means "read more bytes"; `invalid` means the stream can no
 * longer be trusted.
 */
export function readFrame(buffer: Buffer): FrameRead {
  if (buffer.length < 16) return { kind: 'incomplete' }
  if (buffer.readUInt8(0) !== LITTLE_ENDIAN) return { kind: 'invalid', reason: 'endianness' }
  if (buffer.readUInt8(3) !== PROTOCOL_VERSION)
    return { kind: 'invalid', reason: 'protocol-version' }

  const bodyLength = buffer.readUInt32LE(4)
  const headerLength = buffer.readUInt32LE(12)
  if (headerLength > MAX_HEADER_BYTES) return { kind: 'invalid', reason: 'header-too-large' }
  if (bodyLength > MAX_BODY_BYTES) return { kind: 'invalid', reason: 'body-too-large' }

  const headerEnd = 16 + headerLength
  const bodyStart = align(headerEnd, 8)
  const total = bodyStart + bodyLength
  if (buffer.length < total) return { kind: 'incomplete' }

  try {
    const message = decodeMessage(buffer.subarray(0, total), bodyStart, bodyLength, headerLength)
    return { kind: 'message', message, bytes: total }
  } catch (error) {
    return { kind: 'invalid', reason: error instanceof WireError ? error.message : 'malformed' }
  }
}

function decodeMessage(
  frame: Buffer,
  bodyStart: number,
  bodyLength: number,
  headerLength: number,
): DbusMessage {
  const typeCode = frame.readUInt8(1)
  const kind = KIND_BY_TYPE_CODE[typeCode]
  if (kind === undefined) throw new WireError('message-type')
  const flags = frame.readUInt8(2)
  const serial = frame.readUInt32LE(8)
  if (serial === 0) throw new WireError('serial')

  const headerReader = new WireReader(frame, 12)
  const declaredHeaderLength = headerReader.u32()
  if (declaredHeaderLength !== headerLength) throw new WireError('header-length')

  const fields = decodeHeaderFields(headerReader, headerLength)
  const signature = fields.signature ?? ''

  const bodyReader = new WireReader(frame, bodyStart)
  const body = decodeBody(bodyReader, signature)
  const consumed = bodyReader.offset - bodyStart
  const trailing = bodyLength - consumed
  // Body length excludes any padding the writer added after the last value.
  if (trailing < 0 || trailing > 7) throw new WireError('body-length')
  for (let index = 0; index < trailing; index += 1) {
    if (frame[bodyStart + consumed + index] !== 0) throw new WireError('body-padding')
  }

  return {
    kind,
    flags,
    serial,
    replySerial: fields.replySerial ?? null,
    errorName: fields.errorName ?? null,
    path: fields.path ?? null,
    interface: fields.interface ?? null,
    member: fields.member ?? null,
    sender: fields.sender ?? null,
    destination: fields.destination ?? null,
    signature,
    body,
  }
}

interface DecodedHeaderFields {
  readonly path?: string
  readonly interface?: string
  readonly member?: string
  readonly errorName?: string
  readonly replySerial?: number
  readonly destination?: string
  readonly sender?: string
  readonly signature?: string
}

function decodeHeaderFields(reader: WireReader, headerLength: number): DecodedHeaderFields {
  const start = reader.offset
  if (start !== 16) throw new WireError('header-offset')
  const fields: {
    path?: string
    interface?: string
    member?: string
    errorName?: string
    replySerial?: number
    destination?: string
    sender?: string
    signature?: string
  } = {}

  while (reader.offset - start < headerLength) {
    reader.align(8)
    const code = reader.u8()
    const declaredType = HEADER_FIELD_TYPE[code]
    const variantType = readSignature(reader)
    if (declaredType === undefined) {
      // Unknown header fields are ignored as the specification requires, but
      // their declared value is still validated and skipped exactly.
      const skipped = decodeValue(reader, variantType, 0, 0)
      if (skipped.next !== variantType.length) throw new WireError('header-field-type')
      continue
    }
    if (variantType !== declaredType) throw new WireError('header-field-type')

    switch (code) {
      case 1: {
        if (fields.path !== undefined) throw new WireError('duplicate-field')
        fields.path = readString(reader)
        break
      }
      case 2: {
        if (fields.interface !== undefined) throw new WireError('duplicate-field')
        fields.interface = readString(reader)
        break
      }
      case 3: {
        if (fields.member !== undefined) throw new WireError('duplicate-field')
        fields.member = readString(reader)
        break
      }
      case 4: {
        if (fields.errorName !== undefined) throw new WireError('duplicate-field')
        fields.errorName = readString(reader)
        break
      }
      case 5: {
        if (fields.replySerial !== undefined) throw new WireError('duplicate-field')
        reader.align(4)
        fields.replySerial = reader.u32()
        break
      }
      case 6: {
        if (fields.destination !== undefined) throw new WireError('duplicate-field')
        fields.destination = readString(reader)
        break
      }
      case 7: {
        if (fields.sender !== undefined) throw new WireError('duplicate-field')
        fields.sender = readString(reader)
        break
      }
      case 8: {
        if (fields.signature !== undefined) throw new WireError('duplicate-field')
        fields.signature = readSignature(reader)
        break
      }
      case 9: {
        // UNIX_FDS is a count of file descriptors whose handles would follow
        // out of band; this transport never exchanges them.
        reader.align(4)
        reader.u32()
        break
      }
      default:
        throw new WireError('header-field-code')
    }
  }

  if (reader.offset - start !== headerLength) throw new WireError('header-length')
  return fields
}

function decodeBody(reader: WireReader, signature: string): WireValue[] {
  const values: WireValue[] = []
  let index = 0
  while (index < signature.length) {
    const decoded = decodeValue(reader, signature, index, 0)
    values.push(decoded.value)
    index = decoded.next
  }
  return values
}

interface DecodedValue {
  readonly value: WireValue
  readonly next: number
}

function decodeValue(
  reader: WireReader,
  signature: string,
  index: number,
  depth: number,
): DecodedValue {
  if (depth > MAX_DEPTH) throw new WireError('nesting-depth')
  const code = signature[index]
  switch (code) {
    case 'y':
      return { value: reader.u8(), next: index + 1 }
    case 'b': {
      reader.align(4)
      const raw = reader.u32()
      if (raw > 1) throw new WireError('boolean')
      return { value: raw === 1, next: index + 1 }
    }
    case 'u':
      reader.align(4)
      return { value: reader.u32(), next: index + 1 }
    case 'i':
      reader.align(4)
      return { value: reader.i32(), next: index + 1 }
    case 's':
    case 'o':
      return { value: readString(reader), next: index + 1 }
    case 'g':
      return { value: readSignature(reader), next: index + 1 }
    case 'a': {
      const elementIndex = index + 1
      if (signature[elementIndex] === '{') {
        // Only the string-keyed variant dictionary used by notification hints
        // is understood; other dictionaries are outside this subset.
        if (signature.slice(elementIndex, elementIndex + 4) !== '{sv}') {
          throw new WireError('dictionary-signature')
        }
        return decodeDictionary(reader, elementIndex, depth)
      }
      if (elementIndex >= signature.length) throw new WireError('array-signature')
      const next = skipType(signature, elementIndex, depth + 1)
      reader.align(4)
      const byteLength = reader.u32()
      if (byteLength > MAX_ARRAY_BYTES) throw new WireError('array-too-large')
      reader.align(alignmentOf(signature, elementIndex))
      const start = reader.offset
      const values: WireValue[] = []
      while (reader.offset - start < byteLength) {
        const decoded = decodeValue(reader, signature, elementIndex, depth + 1)
        values.push(decoded.value)
      }
      if (reader.offset - start !== byteLength) throw new WireError('array-length')
      return { value: values, next }
    }
    case 'v': {
      const variantSignature = readSignature(reader)
      const decoded = decodeValue(reader, variantSignature, 0, depth + 1)
      if (decoded.next !== variantSignature.length) throw new WireError('variant-signature')
      return { value: decoded.value, next: index + 1 }
    }
    default:
      throw new WireError('type-unsupported')
  }
}

function decodeDictionary(reader: WireReader, elementIndex: number, depth: number): DecodedValue {
  if (depth > MAX_DEPTH) throw new WireError('nesting-depth')
  reader.align(4)
  const byteLength = reader.u32()
  if (byteLength > MAX_ARRAY_BYTES) throw new WireError('array-too-large')
  reader.align(8)
  const start = reader.offset
  const values = new Map<string, WireValue>()
  while (reader.offset - start < byteLength) {
    reader.align(8)
    const key = readString(reader)
    const valueSignature = readSignature(reader)
    const decoded = decodeValue(reader, valueSignature, 0, depth + 1)
    if (decoded.next !== valueSignature.length) throw new WireError('variant-signature')
    values.set(key, decoded.value)
  }
  if (reader.offset - start !== byteLength) throw new WireError('array-length')
  return { value: values, next: elementIndex + 4 }
}

/**
 * Encode one message. Only the fields listed on {@link OutgoingMessage} are
 * written; a missing field required by the message kind is a programming
 * error, so the contract is a throw rather than a silently invalid frame.
 */
export function encodeMessage(message: OutgoingMessage): Buffer {
  validateOutgoing(message)
  const writer = new WireWriter()
  writer.u8(LITTLE_ENDIAN)
  writer.u8(MESSAGE_TYPE_CODE[message.kind])
  writer.u8(message.flags ?? 0)
  writer.u8(PROTOCOL_VERSION)
  writer.u32(0) // Body length, patched after the body is written.
  writer.u32(message.serial)
  writer.u32(0) // Header field array length, patched after the fields.
  const headerStart = writer.length

  for (const field of headerFieldsOf(message)) {
    writer.align(8)
    writer.u8(field.code)
    writeSignature(writer, field.type)
    encodeValue(writer, field.type, 0, field.value, 0)
  }
  writer.patchU32(12, writer.length - headerStart)

  writer.align(8)
  const bodyStart = writer.length
  encodeBody(writer, message.signature ?? '', message.body ?? [])
  writer.patchU32(4, writer.length - bodyStart)
  return writer.finish()
}

function headerFieldsOf(message: OutgoingMessage): HeaderField[] {
  const fields: HeaderField[] = []
  if (message.path !== undefined) fields.push({ code: 1, type: 'o', value: message.path })
  if (message.interface !== undefined) {
    fields.push({ code: 2, type: 's', value: message.interface })
  }
  if (message.member !== undefined) fields.push({ code: 3, type: 's', value: message.member })
  if (message.errorName !== undefined) {
    fields.push({ code: 4, type: 's', value: message.errorName })
  }
  if (message.replySerial !== undefined) {
    fields.push({ code: 5, type: 'u', value: message.replySerial })
  }
  if (message.destination !== undefined) {
    fields.push({ code: 6, type: 's', value: message.destination })
  }
  if (message.sender !== undefined) fields.push({ code: 7, type: 's', value: message.sender })
  if (message.signature !== undefined && message.signature.length > 0) {
    fields.push({ code: 8, type: 'g', value: message.signature })
  }
  return fields
}

function validateOutgoing(message: OutgoingMessage): void {
  if (!Number.isInteger(message.serial) || message.serial < 1 || message.serial > 0xffffffff) {
    throw new RangeError('serial must be a nonzero uint32')
  }
  switch (message.kind) {
    case 'method-call':
      requireField(message.path, 'path')
      requireField(message.member, 'member')
      break
    case 'method-return':
      requireField(message.replySerial, 'replySerial')
      break
    case 'error':
      requireField(message.errorName, 'errorName')
      requireField(message.replySerial, 'replySerial')
      break
    case 'signal':
      requireField(message.path, 'path')
      requireField(message.interface, 'interface')
      requireField(message.member, 'member')
      break
  }
}

function requireField(value: string | number | undefined, name: string): void {
  if (value === undefined) throw new RangeError(`${name} is required for this message kind`)
}

function encodeBody(writer: WireWriter, signature: string, body: readonly WireValue[]): void {
  let index = 0
  let valueIndex = 0
  while (index < signature.length) {
    const value = body[valueIndex]
    if (value === undefined) throw new RangeError('body has fewer values than its signature')
    index = encodeValue(writer, signature, index, value, 0)
    valueIndex += 1
  }
  if (valueIndex !== body.length) throw new RangeError('body has more values than its signature')
}

function encodeValue(
  writer: WireWriter,
  signature: string,
  index: number,
  value: WireValue,
  depth: number,
): number {
  if (depth > MAX_DEPTH) throw new RangeError('nesting-depth')
  const code = signature[index]
  switch (code) {
    case 'y':
      writer.align(1)
      writer.u8(requireNumber(value, 0, 0xff))
      return index + 1
    case 'b': {
      if (typeof value !== 'boolean') throw new RangeError('boolean value expected')
      writer.align(4)
      writer.u32(value ? 1 : 0)
      return index + 1
    }
    case 'u':
      writer.align(4)
      writer.u32(requireNumber(value, 0, 0xffffffff))
      return index + 1
    case 'i':
      writer.align(4)
      writer.i32(requireNumber(value, -0x80000000, 0x7fffffff))
      return index + 1
    case 's':
    case 'o':
      if (typeof value !== 'string') throw new RangeError('string value expected')
      writeString(writer, value)
      return index + 1
    case 'g':
      if (typeof value !== 'string') throw new RangeError('signature value expected')
      writeSignature(writer, value)
      return index + 1
    case 'a': {
      if (signature.slice(index, index + 5) === 'a{sv}') {
        if (Array.isArray(value)) {
          if (value.length !== 0) throw new RangeError('dictionary value expected')
          writer.align(4)
          writer.u32(0)
          // Array data starts on the element boundary even when the array is
          // empty; other D-Bus writers align here, and skipping it would shift
          // every following value by four bytes.
          writer.align(8)
          return index + 5
        }
        if (!(value instanceof Map)) throw new RangeError('dictionary value expected')
        writer.align(4)
        const lengthOffset = writer.length
        writer.u32(0)
        writer.align(8)
        const dataStart = writer.length
        for (const [key, entry] of value) {
          writer.align(8)
          writeString(writer, key)
          const variant = variantOf(entry)
          writeSignature(writer, variant.type)
          encodeValue(writer, variant.type, 0, variant.value, depth + 1)
        }
        writer.patchU32(lengthOffset, writer.length - dataStart)
        return index + 5
      }
      if (signature[index + 1] === '{') throw new RangeError('dictionary signature unsupported')
      if (!Array.isArray(value)) throw new RangeError('array value expected')
      const elementIndex = index + 1
      if (elementIndex >= signature.length) throw new RangeError('array signature incomplete')
      const next = skipType(signature, elementIndex, depth + 1)
      writer.align(4)
      const lengthOffset = writer.length
      writer.u32(0)
      writer.align(alignmentOf(signature, elementIndex))
      const dataStart = writer.length
      for (const element of value) {
        encodeValue(writer, signature, elementIndex, element, depth + 1)
      }
      writer.patchU32(lengthOffset, writer.length - dataStart)
      return next
    }
    default:
      throw new RangeError('signature type unsupported')
  }
}

/** The variant signature one dictionary entry is written with. */
function variantOf(value: WireValue): { readonly type: string; readonly value: WireValue } {
  if (typeof value === 'string') return { type: 's', value }
  if (typeof value === 'boolean') return { type: 'b', value }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value < 0 ? { type: 'i', value } : { type: 'u', value }
  }
  throw new RangeError('unsupported variant value')
}

function requireNumber(value: WireValue, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError('integer value out of range')
  }
  return value
}

function alignmentOf(signature: string, index: number): number {
  switch (signature[index]) {
    case 'y':
    case 'g':
      return 1
    case 'b':
    case 'i':
    case 'u':
    case 's':
    case 'o':
    case 'a':
      return 4
    default:
      throw new RangeError('signature type unsupported')
  }
}

function skipType(signature: string, index: number, depth: number): number {
  if (depth > MAX_DEPTH) throw new RangeError('nesting-depth')
  const code = signature[index]
  switch (code) {
    case 'y':
    case 'b':
    case 'i':
    case 'u':
    case 's':
    case 'o':
    case 'g':
      return index + 1
    case 'a':
      if (signature.slice(index, index + 5) === 'a{sv}') return index + 5
      if (signature[index + 1] === '{') throw new RangeError('dictionary signature unsupported')
      return skipType(signature, index + 1, depth + 1)
    default:
      throw new RangeError('signature type unsupported')
  }
}

function writeString(writer: WireWriter, value: string): void {
  const bytes = Buffer.from(value, 'utf8')
  if (bytes.length > MAX_STRING_BYTES) throw new RangeError('string too long')
  if (value.includes('\u0000')) throw new RangeError('D-Bus strings cannot contain NUL')
  writer.align(4)
  writer.u32(bytes.length)
  writer.bytes(bytes)
  writer.u8(0)
}

function writeSignature(writer: WireWriter, value: string): void {
  if (value.length > 255) throw new RangeError('signature too long')
  for (const char of value) {
    if (char.charCodeAt(0) > 0x7f) throw new RangeError('signature must be ASCII')
  }
  const bytes = Buffer.from(value, 'ascii')
  writer.u8(bytes.length)
  writer.bytes(bytes)
  writer.u8(0)
}

function readSignature(reader: WireReader): string {
  const length = reader.u8()
  const bytes = reader.bytes(length)
  for (const byte of bytes) {
    if (byte > 0x7f) throw new WireError('signature-ascii')
  }
  if (reader.u8() !== 0) throw new WireError('signature-terminator')
  return bytes.toString('ascii')
}

function readString(reader: WireReader): string {
  reader.align(4)
  const length = reader.u32()
  if (length > MAX_STRING_BYTES) throw new WireError('string-too-long')
  const bytes = reader.bytes(length)
  if (reader.u8() !== 0) throw new WireError('string-terminator')
  if (bytes.includes(0)) throw new WireError('string-nul')
  // UTF-8 validation is explicit: Buffer.toString replaces malformed
  // sequences, which would let a hostile bus inject replacement characters
  // into a notification body.
  if (!isUtf8(bytes)) throw new WireError('string-utf8')
  return bytes.toString('utf8')
}

function align(value: number, alignment: number): number {
  return value + ((alignment - (value % alignment)) % alignment)
}
