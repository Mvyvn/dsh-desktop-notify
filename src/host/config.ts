// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Plugin configuration.
 *
 * The schema is strict: a typo in the patch file must fail the load with the
 * offending key, not silently fall back to a default that hides the mistake.
 */

import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import {
  DEFAULT_KIND_SETTINGS,
  type KindSetting,
  normalizeKindSettings,
  SILENCE_MODES,
  type SilenceMode,
} from '../shared/kinds.ts'

export { SILENCE_MODES, type SilenceMode } from '../shared/kinds.ts'

/**
 * Settings-page schema exposed to the DSH Loader.
 *
 * The fields are volatile: the settings service writes them without remounting
 * the plugin, and `parseConfig` returns getters so the running notifier reads
 * the accepted value on every delivery. The page therefore shows live switches
 * rather than a snapshot that only applies after a restart.
 */
export const Config = Schema.object({
  // The plugin page's own switch is the master control. `enabled` stays
  // accepted for old profiles but is hidden and no longer gates delivery.
  enabled: Schema.boolean().default(true).hidden(),
  browser: Schema.boolean()
    .default(true)
    .description('有活动页面时使用浏览器通知；关闭后改走原生通道。')
    .volatile(),
  native: Schema.boolean()
    .default(true)
    .description('没有可投递页面时，允许使用 Windows Toast 或 Linux D-Bus。')
    .volatile(),
  silence: Schema.union(SILENCE_MODES)
    .default('session')
    .description('逐项设置缺少时的默认静默档；session 为当前会话，tab 为任意页面，never 为从不。')
    .volatile(),
  debug: Schema.boolean()
    .default(false)
    .description('写入额外诊断日志；不会记录令牌或通知正文。')
    .volatile(),
  api: Schema.boolean()
    .default(true)
    .description('允许其它插件通过 desktopNotify 服务推送通知。')
    .volatile(),
  // v2 rows kept hidden so an existing profile patch still passes the schema.
  apiEnabled: Schema.boolean().default(true).hidden(),
  ledPort: Schema.string().default('auto').hidden(),
  ledBaud: Schema.number().default(115200).hidden(),
  ledAttention: Schema.boolean().default(true).hidden(),
  types: Schema.array(
    Schema.object({
      kind: Schema.string().required(),
      enabled: Schema.boolean().default(true),
      silence: Schema.union(SILENCE_MODES).default('session'),
    }),
  )
    .default(DEFAULT_KIND_SETTINGS.map((row) => ({ ...row })))
    .description('逐项通知开关与静默档；关闭后该类事件不投递。')
    .volatile(),
})

/** User-visible plugin configuration. */
export interface PluginConfig {
  /** Whether an attached page may receive a browser notification. */
  readonly browser: boolean
  /** Fallback silence policy for a kind with no explicit row. */
  readonly silence: SilenceMode
  /** Whether the native backend may be used when no page is attached. */
  readonly native: boolean
  /** Extra diagnostic logging; never enables token logging. */
  readonly debug: boolean
  /** Whether other plugins may push through the `desktopNotify` service. */
  readonly api: boolean
  /** One complete, ordered row per known kind, read live from the settings. */
  readonly kindSettings: readonly KindSetting[]
}

const KindSettingSchema = z
  .object({
    kind: z.string(),
    enabled: z.boolean().default(true),
    silence: z.enum(SILENCE_MODES).default('session'),
  })
  .strict()

const ConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    browser: z.boolean().default(true),
    silence: z.enum(SILENCE_MODES).default('session'),
    native: z.boolean().default(true),
    debug: z.boolean().default(false),
    api: z.boolean().default(true),
    apiEnabled: z.boolean().optional(),
    ledPort: z.string().optional(),
    ledBaud: z.number().optional(),
    ledAttention: z.boolean().optional(),
    // v2 keys remain accepted so an existing profile patch does not block a
    // load. Rows whose kind no longer exists are dropped by normalization.
    types: z.array(KindSettingSchema).optional(),
    ledEnabled: z.boolean().optional(),
    ledBuzzer: z.boolean().optional(),
    ledBrightness: z.number().optional(),
  })
  .strict()

/**
 * Normalize the Cordis config object.
 *
 * Volatile fields arrive as `{ get() }` wrappers so a settings write can be
 * observed without remounting the plugin. The returned object keeps getters
 * for those fields; callers therefore always read the current accepted value.
 * `undefined` and `null` both mean "no user overrides"; any other malformed
 * value throws with a message naming the key.
 */
export function parseConfig(raw: unknown): PluginConfig {
  const source =
    raw === undefined || raw === null || typeof raw !== 'object'
      ? {}
      : (raw as Record<string, unknown>)
  const initial = {
    ...source,
    enabled: unwrap(source.enabled),
    browser: unwrap(source.browser),
    silence: unwrap(source.silence),
    native: unwrap(source.native),
    debug: unwrap(source.debug),
    api: unwrap(source.api),
    types: unwrap(source.types),
  }
  const parsed = ConfigSchema.safeParse(initial)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    throw new Error(`dsh-desktop-notify: invalid config: ${detail}`)
  }
  const read = <T>(field: string, fallback: T): T => {
    const current = source[field]
    const value = isVolatile(current) ? current.get() : current
    return value === undefined ? fallback : (value as T)
  }
  const silence = (): SilenceMode => read('silence', parsed.data.silence)
  const api = (): boolean => {
    if (source.api !== undefined) return read('api', parsed.data.api)
    if (source.apiEnabled !== undefined) return read('apiEnabled', parsed.data.api)
    return parsed.data.api
  }
  return {
    get browser() {
      return read('browser', parsed.data.browser)
    },
    get silence() {
      return silence()
    },
    get native() {
      return read('native', parsed.data.native)
    },
    get debug() {
      return read('debug', parsed.data.debug)
    },
    get api() {
      return api()
    },
    get kindSettings() {
      return normalizeKindSettings(read('types', parsed.data.types), silence())
    },
  }
}

interface VolatileLike {
  get(): unknown
}

function isVolatile(value: unknown): value is VolatileLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  )
}

function unwrap(value: unknown): unknown {
  return isVolatile(value) ? value.get() : value
}
