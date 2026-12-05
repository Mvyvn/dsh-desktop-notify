// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Notification text: a normalized DSH event becomes one bounded intent.
 *
 * The host maps its own event shapes onto {@link NotificationEvent}; this
 * module owns the user-visible wording and the code-point limits. Text is
 * collapsed to one line so a notification cannot smuggle control characters
 * into a toast or an HTML response.
 */

import { LIMITS } from '../shared/contract.ts'
import type { ClickTarget } from '../shared/target.ts'

/** Events that produce a notification. */
export const NOTIFICATION_KINDS = [
  'turn-end',
  'approval-asked',
  'job-settled',
  'team-task',
  'compaction-end',
  'subagent-end',
  'goal-changed',
  'schedule',
] as const

/** One notifying event kind. */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

/** A host event normalized to the facts the wording needs. */
export interface NotificationEvent {
  readonly kind: NotificationKind
  readonly sessionId: string | null
  readonly sessionTitle: string | null
  readonly detail: string | null
}

/** The bounded notification a channel receives. */
export interface NotificationIntent {
  readonly kind: NotificationKind
  readonly target: ClickTarget
  readonly title: string
  readonly body: string
}

interface Template {
  readonly title: string
  readonly body: (name: string) => string
}

const TEMPLATES: Record<NotificationKind, Template> = {
  'turn-end': {
    title: '回复已完成',
    body: (name) => `${name} 的本轮回复已完成。`,
  },
  'approval-asked': {
    title: '等待你的确认',
    body: (name) => `${name} 有一个待批准的请求。`,
  },
  'job-settled': {
    title: '后台任务已结束',
    body: (name) => `${name} 的后台任务已结束。`,
  },
  'team-task': {
    title: '队友任务有更新',
    body: (name) => `${name} 的队友任务状态已变化。`,
  },
  'compaction-end': {
    title: '上下文压缩完成',
    body: (name) => `${name} 已完成上下文压缩。`,
  },
  'subagent-end': {
    title: '子代理已完成',
    body: (name) => `${name} 的子代理已结束。`,
  },
  'goal-changed': {
    title: '目标状态已更新',
    body: (name) => `${name} 的目标状态已变化。`,
  },
  schedule: {
    title: '定时任务已触发',
    body: (name) => `${name} 的定时任务已触发。`,
  },
}

/** Collapse every whitespace/control run to one space and trim the ends. */
export function normalizeText(value: string): string {
  return (
    value
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the purpose of this strip
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/**
 * Truncate to `max` Unicode code points, appending an ellipsis when cut.
 * Counting code points keeps a surrogate pair intact.
 */
export function truncateCodePoints(value: string, max: number): string {
  if (max < 1) return ''
  const points = Array.from(value)
  if (points.length <= max) return value
  return `${points.slice(0, max - 1).join('')}…`
}

/** Build the bounded intent for one event. */
export function buildNotification(event: NotificationEvent): NotificationIntent {
  const template = TEMPLATES[event.kind]
  const name = normalizeText(event.sessionTitle ?? '会话')
  const detail = normalizeText(event.detail ?? '')
  const sentence = template.body(name)
  const body = detail.length === 0 ? sentence : `${sentence} ${detail}`
  const target: ClickTarget =
    event.sessionId === null ? { kind: 'none' } : { kind: 'session', sessionId: event.sessionId }
  return {
    kind: event.kind,
    target,
    title: truncateCodePoints(template.title, LIMITS.titleCodePoints),
    body: truncateCodePoints(body, LIMITS.bodyCodePoints),
  }
}
