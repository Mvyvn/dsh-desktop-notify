// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Redaction around the host logger.
 *
 * Two rules are unconditional: a capability token never reaches a log line,
 * and a field whose name says token/cookie/secret/URL is replaced whole. The
 * wrapper stays at the composition boundary so every module keeps logging
 * through the same interface.
 */

import type { LoggerLike } from './dsh.ts'

const SENSITIVE_KEY = /token|authorization|cookie|secret|password|deeplink|url/i
const TOKEN_PATTERN = /ddn1\.[A-Za-z0-9._-]+/g
const MAX_DEPTH = 3

function redactString(value: string): string {
  return value.replace(TOKEN_PATTERN, '[redacted]')
}

/** Recursively redact one log field value. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactString(value)
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1))
  const output: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    output[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactValue(item, depth + 1)
  }
  return output
}

/** Wrap a logger so every call is redacted before it leaves the plugin. */
export function createSafeLogger(
  base: LoggerLike,
  options: { readonly debug?: () => boolean } = {},
): LoggerLike {
  const wrap = (method: keyof LoggerLike) => (fields: Record<string, unknown>, message: string) => {
    const redacted = redactValue(fields) as Record<string, unknown>
    base[method](redacted, redactString(message))
  }
  const debugEnabled = options.debug ?? (() => true)
  return {
    debug: (fields, message) => {
      if (!debugEnabled()) return
      const redacted = redactValue(fields) as Record<string, unknown>
      base.debug(redacted, redactString(message))
    },
    info: wrap('info'),
    warn: wrap('warn'),
    error: wrap('error'),
  }
}
