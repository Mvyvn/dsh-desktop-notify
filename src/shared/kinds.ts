// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The notification vocabulary shared by the host, the domain, and the plugin
 * page.
 *
 * This module is a leaf: it has no imports, so both the host configuration
 * and the browser bundle can use one list. Keeping the list here prevents the
 * settings page from offering a switch the notifier does not understand.
 */

/** The silence policies a notification kind may choose. */
export const SILENCE_MODES = ['session', 'tab', 'never'] as const

/** One configured silence policy. */
export type SilenceMode = (typeof SILENCE_MODES)[number]

/** Every event that can produce a notification. */
export const NOTIFICATION_KINDS = [
  'startup',
  'turn-end',
  'terminal',
  'approval-asked',
  'question',
  'denied',
  'job-settled',
  'team-task',
  'compaction-end',
  'subagent-end',
  'goal-changed',
  'schedule',
] as const

/** One kind of notifying event. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

/**
 * Kind used only by the external `desktopNotify` service.
 *
 * It is deliberately not in {@link NOTIFICATION_KINDS}: the plugin page offers
 * one row per DSH event, and an external push is not a DSH event. The notifier
 * still needs an intent kind for logging and for the one shared delivery path.
 */
export const EXTERNAL_KIND = 'external' as const

/** The intent kind: a DSH event or one external push. */
export type IntentKind = NotificationKind | typeof EXTERNAL_KIND

/** One row of the per-kind configuration. */
export interface KindSetting {
  readonly kind: NotificationKind
  readonly enabled: boolean
  readonly silence: SilenceMode
}

/**
 * The behavior before per-kind settings existed: every kind is on, and the
 * global silence policy decides whether a focused session or tab suppresses
 * it. Unknown rows in an old profile are ignored rather than trusted.
 */
export const DEFAULT_KIND_SETTINGS: readonly KindSetting[] = NOTIFICATION_KINDS.map((kind) => ({
  kind,
  enabled: true,
  silence: kind === 'startup' ? 'never' : 'session',
}))

/** Kinds whose silence policy is fixed: they have no session/tab to watch. */
export function isFixedNeverSilence(kind: NotificationKind): boolean {
  return kind === 'startup'
}

/** Whether a string names a kind this version can deliver. */
export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value)
}

/** Whether a value is one of the accepted silence policies. */
export function isSilenceMode(value: unknown): value is SilenceMode {
  return typeof value === 'string' && (SILENCE_MODES as readonly string[]).includes(value)
}

/**
 * v2 setting names that map onto a v3 kind with the same meaning.
 *
 * Only rows whose name changed belong here; a v2 row already spelled like its
 * v3 kind (`denied`, `schedule`, `startup`) is read by the second pass below.
 * v2 `ask` was the question prompt, and `denied` the automatic rejection.
 */
const LEGACY_KIND_ALIASES: Readonly<Record<string, NotificationKind>> = {
  task: 'turn-end',
  ask: 'question',
  subagent: 'subagent-end',
  goal: 'goal-changed',
  jobs: 'job-settled',
  team: 'team-task',
  compaction: 'compaction-end',
}

/**
 * Normalize an accepted `types` value into exactly one row per known kind.
 *
 * A missing row falls back to enabled with `fallbackSilence`; a malformed row
 * is skipped instead of failing the whole plugin, because a settings file is
 * user-editable and one typo must not silence every notification. v2 rows
 * whose meaning survived are carried over, so upgrading does not silently
 * re-enable the kinds the user had switched off.
 */
export function normalizeKindSettings(
  raw: unknown,
  fallbackSilence: SilenceMode = 'session',
): readonly KindSetting[] {
  const byKind = new Map<NotificationKind, KindSetting>()
  for (const kind of NOTIFICATION_KINDS) {
    byKind.set(kind, {
      kind,
      enabled: true,
      silence: isFixedNeverSilence(kind) ? 'never' : fallbackSilence,
    })
  }
  if (!Array.isArray(raw)) return [...byKind.values()]

  const apply = (kind: NotificationKind, record: Record<string, unknown>): void => {
    byKind.set(kind, {
      kind,
      enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
      silence: isFixedNeverSilence(kind)
        ? 'never'
        : isSilenceMode(record.silence)
          ? record.silence
          : fallbackSilence,
    })
  }

  // Legacy rows first: an explicit v3 row for the same kind wins.
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const legacy = typeof record.kind === 'string' ? LEGACY_KIND_ALIASES[record.kind] : undefined
    if (legacy !== undefined) apply(legacy, record)
  }
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    if (isNotificationKind(record.kind)) apply(record.kind, record)
  }
  return [...byKind.values()]
}

/** Read one kind's setting, falling back to "on, inherit the default". */
export function kindSettingOf(
  settings: readonly KindSetting[],
  kind: NotificationKind,
  fallbackSilence: SilenceMode = 'session',
): KindSetting {
  for (const row of settings) {
    if (row.kind === kind && isFixedNeverSilence(kind)) return { ...row, silence: 'never' }
    if (row.kind === kind) return row
  }
  return {
    kind,
    enabled: true,
    silence: isFixedNeverSilence(kind) ? 'never' : fallbackSilence,
  }
}
