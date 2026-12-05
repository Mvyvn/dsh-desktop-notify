// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Plugin configuration.
 *
 * The schema is strict: a typo in the patch file must fail the load with the
 * offending key, not silently fall back to a default that hides the mistake.
 */

import { z } from 'zod'

/** Silence policy values, mirrored by the domain layer. */
export const SILENCE_MODES = ['session', 'tab', 'never'] as const

/** User-visible plugin configuration. */
export interface PluginConfig {
  /** Master switch; `false` keeps the routes but sends no notification. */
  readonly enabled: boolean
  /** When a notification is withheld. */
  readonly silence: (typeof SILENCE_MODES)[number]
  /** Whether the native backend may be used when no page is attached. */
  readonly native: boolean
  /** Extra diagnostic logging; never enables token logging. */
  readonly debug: boolean
}

const ConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    silence: z.enum(SILENCE_MODES).default('session'),
    native: z.boolean().default(true),
    debug: z.boolean().default(false),
    // v2 keys kept as accepted-but-ignored so an existing profile patch still
    // boots. Per-kind routing and LED settings have no v3 equivalent.
    types: z.array(z.unknown()).optional(),
    ledEnabled: z.boolean().optional(),
    ledBuzzer: z.boolean().optional(),
    ledBrightness: z.number().optional(),
  })
  .strict()

/**
 * Normalize the Cordis config object.
 *
 * `undefined` and `null` both mean "no user overrides"; any other malformed
 * value throws with a message naming the key.
 */
export function parseConfig(raw: unknown): PluginConfig {
  const source = raw === undefined || raw === null ? {} : raw
  const parsed = ConfigSchema.safeParse(source)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    throw new Error(`dsh-desktop-notify: invalid config: ${detail}`)
  }
  return {
    enabled: parsed.data.enabled,
    silence: parsed.data.silence,
    native: parsed.data.native,
    debug: parsed.data.debug,
  }
}
