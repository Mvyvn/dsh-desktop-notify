// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * DSH session events, normalized to notification intents.
 *
 * The host owns the event shapes; this adapter reads only the fields the
 * wording needs (`type`, `data.reason`, `data.source.kind`) and ignores
 * everything else. An event this version does not understand is skipped —
 * never guessed into a notification.
 */

import {
  buildNotification,
  type NotificationEvent,
  type NotificationKind,
} from '../domain/notification.ts'
import type { LoggerLike } from './dsh.ts'
import type { Notifier } from './notifier.ts'

/** The Cordis context slice the session listener needs. */
export interface SessionSource {
  on(event: 'session/event', listener: (session: unknown, event: unknown) => void): () => void
  effect(execute: () => unknown, label?: string): () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function sessionIdOf(session: unknown): string | null {
  if (!isRecord(session)) return null
  if (typeof session.id === 'string' && session.id.length > 0) return session.id
  const header = session.header
  return isRecord(header) && typeof header.id === 'string' && header.id.length > 0
    ? header.id
    : null
}

function dataOf(event: Record<string, unknown>): Record<string, unknown> {
  return isRecord(event.data) ? event.data : {}
}

function detailOf(event: Record<string, unknown>): string | null {
  const data = dataOf(event)
  if (typeof data.reason === 'string' && data.reason.length > 0) return data.reason
  if (typeof data.outcome === 'string' && data.outcome.length > 0) return data.outcome
  return null
}

/**
 * Map one event to the wording facts, or `null` when it is not notifying.
 *
 * A scheduled invocation arrives as `user/message`; a human prompt has
 * `source.kind === 'user'` and must not notify, because the user just typed it.
 */
export function intentFromSessionEvent(session: unknown, event: unknown): NotificationEvent | null {
  if (!isRecord(event) || typeof event.type !== 'string') return null
  const sessionId = sessionIdOf(session)
  if (sessionId === null) return null
  const data = dataOf(event)

  let kind: NotificationKind
  switch (event.type) {
    case 'turn/end':
      kind = 'turn-end'
      break
    case 'approval/asked':
      kind = 'approval-asked'
      break
    case 'job/settled':
      kind = 'job-settled'
      break
    case 'team/task':
      kind = 'team-task'
      break
    case 'compaction/end':
      kind = 'compaction-end'
      break
    case 'user/message': {
      const source = data.source
      if (!isRecord(source) || source.kind !== 'schedule') return null
      kind = 'schedule'
      break
    }
    default:
      return null
  }

  return {
    kind,
    sessionId,
    sessionTitle: null,
    detail: detailOf(event),
  }
}

/**
 * Subscribe the notifier to session events for one plugin life.
 *
 * A failed notification is logged and dropped; it must not break the session
 * event bus for the next event.
 */
export function startSessions(ctx: SessionSource, notifier: Notifier, logger: LoggerLike): void {
  ctx.effect(
    () =>
      ctx.on('session/event', (session, event) => {
        const intent = intentFromSessionEvent(session, event)
        if (intent === null) return
        void notifier.notify(buildNotification(intent)).catch((error: unknown) => {
          logger.error(
            { kind: intent.kind, error: error instanceof Error ? error.name : 'unknown' },
            'notification.failed',
          )
        })
      }),
    'dsh-desktop-notify: session events',
  )
}
