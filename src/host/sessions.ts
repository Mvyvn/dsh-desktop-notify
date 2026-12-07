// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * DSH host events, normalized to notification intents.
 *
 * The host owns the event shapes; this adapter reads only the fields the
 * wording needs and ignores everything else. An event this version does not
 * understand is skipped — never guessed into a notification.
 *
 * v2's message layout is preserved: `workspace/session:detail`. The session
 * title comes from DSH's own `sessionTitle` service (the same source the Web
 * GUI uses), and the workspace is the basename of the session's working
 * directory. Neither is ever replaced by the literal word "会话".
 */

import { basename } from 'node:path'
import {
  buildNotification,
  type NotificationEvent,
  type NotificationKind,
  type NotificationVariant,
  truncateCodePoints,
} from '../domain/notification.ts'
import { LIMITS } from '../shared/contract.ts'
import type { LoggerLike } from './dsh.ts'
import type { Notifier } from './notifier.ts'

/**
 * Bound one event string before it is retained in a table or used as a map key.
 *
 * The visible body is truncated to the same limit later, so trimming here does
 * not change what the user reads; it keeps a multi-megabyte tool payload from
 * staying resident until its dedupe entry expires.
 */
function boundedText(value: string, max: number = LIMITS.bodyCodePoints): string {
  return value.length <= max ? value : truncateCodePoints(value, max)
}

/** Optional host services the wording reads; all may be absent. */
export interface SessionFacts {
  get?(name: string): unknown
  /** Last assistant text captured for a session, if one was seen. */
  lastOutput?(sessionId: string): string | null
}

/** The Cordis context slice the session listener needs. */
export interface SessionSource extends SessionFacts {
  on(
    event: 'session/event' | 'subagent/end',
    listener: (first: unknown, second?: unknown) => void,
  ): () => void
  on(
    event: 'user-questions/request',
    listener: (request: unknown, next: () => Promise<unknown>) => unknown,
    options?: boolean | { readonly prepend?: boolean; readonly global?: boolean },
  ): () => void
  effect(execute: () => unknown, label?: string): () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function headerOf(session: unknown): Record<string, unknown> | null {
  const header = isRecord(session) ? session.header : undefined
  return isRecord(header) ? header : null
}

function sessionIdOf(session: unknown): string | null {
  if (!isRecord(session)) return null
  const id = stringOf(session.id) ?? stringOf(headerOf(session)?.id)
  return id
}

/** Basename of the session's working directory, as v2 showed it. */
function workspaceOf(session: unknown): string | null {
  const cwd = stringOf(headerOf(session)?.cwd)
  if (cwd === null) return null
  const trimmed = cwd.replace(/[\\/]+$/, '')
  if (trimmed.length === 0) return null
  return basename(trimmed) || null
}

/** Read one optional service without letting a guard rejection escape. */
function serviceOf(source: SessionFacts | undefined, name: string): Record<string, unknown> | null {
  if (source?.get === undefined) return null
  try {
    const service = source.get(name)
    return isRecord(service) ? service : null
  } catch {
    return null
  }
}

/** The title DSH shows for this exact session, or a header fallback. */
function titleOf(source: SessionFacts | undefined, session: unknown): string | null {
  const service = serviceOf(source, 'sessionTitle')
  const get = service?.get
  if (typeof get === 'function') {
    try {
      const snapshot = get.call(service, session)
      const title = isRecord(snapshot) ? stringOf(snapshot.title) : null
      if (title !== null) return title
    } catch {
      // A title read must never suppress the notification itself.
    }
  }
  return stringOf(headerOf(session)?.title)
}

/** Resolve a session id through DSH's session store, when it is available. */
function sessionById(source: SessionFacts | undefined, id: string | null): unknown {
  if (id === null) return undefined
  const sessions = serviceOf(source, 'sessions')
  const get = sessions?.get
  if (typeof get !== 'function') return undefined
  try {
    return get.call(sessions, id)
  } catch {
    return undefined
  }
}

/**
 * Walk `header.parentSession` to the session a subagent belongs to.
 *
 * Only a subagent is reported through its parent: a fork keeps the lineage id
 * but is an ordinary session, and its own title and deep link are the right
 * ones. DSH marks the two cases with `header.origin`.
 */
function rootSessionOf(source: SessionFacts | undefined, session: unknown): unknown {
  let current = session
  const seen = new Set<string>()
  for (let depth = 0; depth < 16; depth += 1) {
    if (stringOf(headerOf(current)?.origin) !== 'subagent') break
    const parentId = stringOf(headerOf(current)?.parentSession)
    if (parentId === null || seen.has(parentId)) break
    const parent = sessionById(source, parentId)
    if (parent === undefined) break
    seen.add(parentId)
    current = parent
  }
  return current
}

function factsOf(
  source: SessionFacts | undefined,
  session: unknown,
): Omit<NotificationEvent, 'kind' | 'detail'> {
  const root = rootSessionOf(source, session)
  return {
    sessionId: sessionIdOf(root) ?? sessionIdOf(session),
    sessionTitle: titleOf(source, root),
    workspace: workspaceOf(root) ?? workspaceOf(session),
  }
}

/** Whether a turn ended normally. A missing reason is treated as success. */
function turnCompleted(reason: unknown): boolean {
  if (reason === undefined || reason === null || reason === '') return true
  if (typeof reason === 'string') return reason === 'completed'
  if (!isRecord(reason)) return true
  const kind = stringOf(reason.kind)
  return kind === null || kind === 'completed'
}

/** Human wording for a `turn/end` reason, matching v2's table. */
export function turnEndText(reason: unknown): string {
  if (typeof reason === 'string') {
    if (reason === '' || reason === 'completed') return '任务已完成'
    return reason
  }
  if (!isRecord(reason)) return '任务已完成'
  switch (stringOf(reason.kind)) {
    case 'completed':
      return '任务已完成'
    case 'aborted': {
      const cause = isRecord(reason.reason) ? reason.reason : {}
      switch (stringOf(cause.kind)) {
        case 'user':
          return '用户中止'
        case 'parent':
          return '母会话中止'
        case 'disposed':
          return '会话已关闭'
        case 'hook': {
          const text = stringOf(cause.reason)
          return text === null ? '被 hook 中止' : `被 hook 中止（${text}）`
        }
        default:
          return '已中止'
      }
    }
    case 'max-tokens':
      return '达到输出 token 上限'
    case 'blocked':
      return '回合被阻塞'
    case 'error':
      return `错误（${failureText(reason)}）`
    case 'crash-orphaned':
      return `异常中断（${failureText(reason)}）`
    case 'interrupted':
      return '异常中断（服务重启）'
    case 'forked':
      return '异常中断（分叉时回合未结束）'
    default: {
      const kind = stringOf(reason.kind)
      return kind === null ? '未知错误' : `未知错误（${kind}）`
    }
  }
}

/** The most specific failure fact a `turn/end` error payload carries. */
function failureText(reason: Record<string, unknown>): string {
  const error = isRecord(reason.error) ? reason.error : {}
  const cause = isRecord(reason.reason) ? reason.reason : {}
  return (
    stringOf(error.message) ??
    stringOf(cause.message) ??
    stringOf(error.code) ??
    stringOf(cause.code) ??
    stringOf(reason.message) ??
    '未知原因'
  )
}

/** A rejection this close to its ask was decided without a human. */
const AUTO_REJECT_WINDOW_MS = 500

/** The same prompt announced twice within this window is one prompt. */
const QUESTION_DEDUPE_MS = 5_000

/** The model-facing name of the question tool. */
const ASK_TOOL = 'ask_user_question'

/** Tool arguments, normalized from the wire's JSON string when needed. */
function argumentsOf(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  if (typeof value !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** The first question of a `questions` array; the header is not part of it. */
function firstQuestionWording(value: unknown): string | null {
  const questions = Array.isArray(value) ? value : []
  const first = questions[0]
  const text = isRecord(first) ? stringOf(first.question) : null
  return text === null ? null : boundedText(text)
}

/** One `user-questions/request` waterfall payload as a question notification. */
export function questionIntentFromRequest(
  request: unknown,
  source?: SessionFacts,
): NotificationEvent | null {
  if (!isRecord(request)) return null
  const detail = firstQuestionWording(request.questions)
  if (detail === null) return null
  const agent = isRecord(request.agent) ? request.agent : null
  const session = agent !== null && isRecord(agent.session) ? agent.session : undefined
  return {
    ...factsOf(source, session),
    kind: 'question',
    detail,
    variant: 'pending',
  }
}

/**
 * One `tool/ptc-dispatch` event as a question notification.
 *
 * A question asked from `run_code` does not reach the waterfall on every DSH
 * build, so the sub-dispatch log is the second entrance. Null for every other
 * tool, and for a payload this mapping cannot read.
 */
export function questionIntentFromPtc(
  session: unknown,
  data: Record<string, unknown>,
  source?: SessionFacts,
): NotificationEvent | null {
  if (stringOf(data.name) !== ASK_TOOL) return null
  const args = argumentsOf(data.arguments)
  const detail = firstQuestionWording(args.questions)
  if (detail === null) return null
  return {
    ...factsOf(source, session),
    kind: 'question',
    detail,
    variant: 'pending',
  }
}

/** Facts remembered between `approval/asked` and its decision. */
export interface PendingApproval {
  readonly tool: string
  readonly reason: string | null
  readonly at: number
}

/**
 * An `approval/decided` outcome as a rejection notification.
 *
 * Only a rejection inside {@link AUTO_REJECT_WINDOW_MS} of the ask is reported:
 * a slower rejection means a human answered in the panel, and announcing it
 * would echo the action the user just took.
 */
export function deniedIntentFromDecision(
  session: unknown,
  data: Record<string, unknown>,
  pending: Map<string, PendingApproval>,
  now: number,
  source?: SessionFacts,
): NotificationEvent | null {
  const id = stringOf(data.id)
  const approval = id === null ? undefined : pending.get(id)
  if (id !== null) pending.delete(id)
  if (stringOf(data.outcome) !== 'rejected') return null
  if (approval === undefined || now - approval.at > AUTO_REJECT_WINDOW_MS) return null
  return {
    ...factsOf(source, session),
    kind: 'denied',
    detail: `[${approval.tool}]${approval.reason ?? '操作未获批准'}`,
    variant: 'failure',
  }
}

/** `label + 状态`, matching v2's job wording. */
export function jobSettledText(data: Record<string, unknown>): string {
  const label = stringOf(data.label) ?? stringOf(data.jobId) ?? '后台任务'
  switch (stringOf(data.status)) {
    case 'failed':
      return `${label}失败`
    case 'killed':
      return `${label}被终止`
    default:
      return `${label}已完成`
  }
}

/** `[tool] reason`, or the generic approval sentence when no reason exists. */
export function approvalText(data: Record<string, unknown>): string {
  const tool = stringOf(data.toolName) ?? '工具'
  const reason = stringOf(data.reason) ?? '等待你的确认'
  return `[${tool}]${reason}`
}

/** Task subject only; the title row carries the state, matching v2. */
export function teamTaskText(data: Record<string, unknown>): string {
  const task = isRecord(data.task) ? data.task : {}
  return stringOf(task.subject) ?? stringOf(data.subject) ?? '团队任务'
}

/** Goal wording; `null` means this mutation should not notify. */
export function goalText(data: Record<string, unknown>): string | null {
  const operation = stringOf(data.operation)
  if (operation === 'clear') return null
  const goal = isRecord(data.goal) ? data.goal : {}
  const objective = stringOf(goal.objective) ?? '目标'
  const phase = stringOf(goal.phase)
  if (operation === 'complete' || phase === 'complete') return `${objective}-已完成`
  if (operation === 'block' || phase === 'blocked') {
    const blocked = isRecord(goal.blockedReason) ? goal.blockedReason : {}
    const message = stringOf(blocked.message)
    return message === null ? `${objective}（已阻塞）` : `${objective}（${message}）`
  }
  return null
}

/** First text block of a scheduled `user/message`, with DSH's framing removed. */
export function scheduleText(data: Record<string, unknown>): string {
  const content = data.content
  if (Array.isArray(content)) {
    for (const block of content) {
      const raw = isRecord(block) ? stringOf(block.text) : null
      if (raw === null) continue
      const prompt = /^reminder_prompt_json:\s*(.+)$/m.exec(raw)?.[1]
      if (prompt !== undefined) {
        try {
          const parsed: unknown = JSON.parse(prompt)
          const text = stringOf(parsed)
          if (text !== null) return text
        } catch {
          // A malformed frame is not worth failing the notification over.
        }
      }
      const batch = /^reminders_json:\s*(.+)$/m.exec(raw)?.[1]
      if (batch !== undefined) {
        try {
          const parsed: unknown = JSON.parse(batch)
          if (Array.isArray(parsed)) {
            for (const row of parsed) {
              const text = isRecord(row) ? stringOf(row.reminder_prompt) : null
              if (text !== null) return text
            }
          }
        } catch {
          // Fall through to the framed text rather than dropping the notice.
        }
      }
      return raw
    }
  }
  return '定时任务已触发'
}

/** `subName` plus v2's terminal-reason wording. */
function toolResultText(data: Record<string, unknown>): string | null {
  const message = isRecord(data.message) ? data.message : {}
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    parts.push(block.text)
  }
  return parts.length === 0 ? null : parts.join('\n')
}

/** Parsed facts of a successful `terminal_open`. */
export interface TerminalOpenFacts {
  readonly sessionId: string
  readonly name: string | null
  readonly type: string | null
}

/** Parse the model-facing `started terminal session ...` result. */
export function parseTerminalOpen(text: string): TerminalOpenFacts | null {
  const match = /started terminal session ([^\s(]+)(?: \(([^)]*)\))?(?: \[type: ([^\]]+)\])?/.exec(
    text,
  )
  if (match === null) return null
  const sessionId = match[1]
  if (sessionId === undefined) return null
  return { sessionId, name: match[2] ?? null, type: match[3] ?? null }
}

/** Parsed facts of a `terminal_close` result. */
export function parseTerminalClose(text: string): { sessionId: string | null; reason: string } {
  const already = /terminal session ([^\s]+) was already closing/.exec(text)
  if (already !== null) return { sessionId: already[1] ?? null, reason: '已在关闭' }
  const closed = /closed terminal session ([^\s]+)/.exec(text)
  if (closed !== null) return { sessionId: closed[1] ?? null, reason: '已关闭' }
  return { sessionId: null, reason: '已终止' }
}

/** Body detail for a terminal start/stop. */
export function terminalText(label: string, started: boolean, reason?: string): string {
  return started ? `${label}已启动` : `${label}已终止（${reason ?? '已终止'}）`
}

/**
 * v2's subagent ending wording, without the child's name: the name moved into
 * the location prefix, so the body is `workspace/parent/child:reason`.
 */
export function subagentText(stopReason: string | null): string {
  const raw = stopReason === null ? '' : stopReason.trim().toLowerCase()
  switch (raw) {
    case '':
      return '未提供终止原因'
    case 'completed':
      return '已完成'
    case 'aborted':
    case 'abort':
    case 'cancelled':
    case 'canceled':
    case 'killed':
    case 'terminated':
    case 'stopped':
    case 'interrupted':
      return '已终止'
    case 'error':
    case 'failed':
    case 'failure':
      return '出错'
    case 'max-tokens':
    case 'max_tokens':
      return '达到 token 上限'
    case 'refusal':
    case 'refused':
      return '拒绝执行'
    case 'timeout':
    case 'timed-out':
    case 'timed_out':
      return '超时'
    default:
      return `终止（${raw}）`
  }
}

/**
 * Map one session event to the wording facts, or `null` when it is not
 * notifying.
 *
 * A scheduled invocation arrives as `user/message`; a human prompt has
 * `source.kind === 'user'` and must not notify, because the user just typed it.
 */
export function intentFromSessionEvent(
  session: unknown,
  event: unknown,
  source?: SessionFacts,
): NotificationEvent | null {
  if (!isRecord(event) || typeof event.type !== 'string') return null
  // One session event arrives for every step and tool call, but only a few
  // types notify. The wording is the cheap gate: the facts read the title
  // service, which folds the session's whole event log, so they are read only
  // for an event that actually becomes a notification.
  const wording = sessionWording(
    session,
    event.type,
    isRecord(event.data) ? event.data : {},
    source,
  )
  if (wording === null) return null
  const facts = factsOf(source, session)
  if (facts.sessionId === null) return null
  return { ...facts, ...wording }
}

/** The parts of an intent the event type selects. */
interface SessionWording {
  readonly kind: NotificationKind
  readonly detail: string
  readonly variant: NotificationVariant
}

/** Kind-specific wording of one session event; `null` when it is not one. */
function sessionWording(
  session: unknown,
  type: string,
  data: Record<string, unknown>,
  source?: SessionFacts,
): SessionWording | null {
  switch (type) {
    case 'turn/end': {
      // A subagent's turn also produces subagent/end; notifying both would
      // duplicate the same completion. Forks are ordinary sessions and stay.
      if (stringOf(headerOf(session)?.origin) === 'subagent') return null
      if (!turnCompleted(data.reason)) {
        return { kind: 'turn-end', detail: turnEndText(data.reason), variant: 'failure' }
      }
      const sessionId = sessionIdOf(session)
      const output = sessionId === null ? null : (source?.lastOutput?.(sessionId) ?? null)
      return {
        kind: 'turn-end',
        detail:
          output === null
            ? '任务已完成'
            : trimTrailingColon(firstParagraph(plainText(output))) || '任务已完成',
        variant: 'success',
      }
    }
    case 'approval/asked':
      return { kind: 'approval-asked', detail: approvalText(data), variant: 'neutral' }
    case 'job/settled': {
      // Subagent jobs are reported by `subagent/end`, with the child's title.
      if (stringOf(data.kind) === 'subagent') return null
      const status = stringOf(data.status)
      return {
        kind: 'job-settled',
        detail: jobSettledText(data),
        variant: status === 'failed' || status === 'killed' ? 'failure' : 'success',
      }
    }
    case 'team/task': {
      const task = isRecord(data.task) ? data.task : {}
      return {
        kind: 'team-task',
        detail: teamTaskText(data),
        variant: stringOf(task.status) === 'completed' ? 'success' : 'pending',
      }
    }
    case 'compaction/end':
      return { kind: 'compaction-end', detail: '上下文已智能压缩', variant: 'success' }
    case 'goal/change': {
      const text = goalText(data)
      if (text === null) return null
      const goal = isRecord(data.goal) ? data.goal : {}
      return {
        kind: 'goal-changed',
        detail: text,
        variant:
          stringOf(data.operation) === 'block' || stringOf(goal.phase) === 'blocked'
            ? 'failure'
            : 'success',
      }
    }
    case 'user/message': {
      const sourceKind = isRecord(data.source) ? stringOf(data.source.kind) : null
      if (sourceKind !== 'schedule') return null
      return { kind: 'schedule', detail: scheduleText(data), variant: 'neutral' }
    }
    default:
      return null
  }
}

/** Map one `subagent/end` service event to a session-targeted notification. */
export function intentFromSubagentEnd(
  info: unknown,
  source?: SessionFacts,
): NotificationEvent | null {
  if (!isRecord(info)) return null
  const parentId = stringOf(info.parentSessionId)
  const childId = stringOf(info.id)
  const parent = sessionById(source, parentId)
  const child = sessionById(source, childId)
  const root = rootSessionOf(source, parent ?? child)
  const targetId = sessionIdOf(root) ?? parentId ?? childId
  if (targetId === null) return null
  const subName = titleOf(source, child) ?? childId ?? '子代理'
  const rootTitle = titleOf(source, root)
  const stopReason = stringOf(info.stopReason)
  return {
    kind: 'subagent-end',
    sessionId: targetId,
    // The child is part of the location, so one line still answers "who
    // finished" and "in which session" without repeating the name in the body.
    sessionTitle: rootTitle === null ? subName : `${rootTitle}/${subName}`,
    workspace: workspaceOf(root) ?? workspaceOf(parent) ?? workspaceOf(child),
    detail: subagentText(stopReason),
    variant: stopReason?.toLowerCase() === 'completed' ? 'success' : 'failure',
  }
}

/** Text of the last assistant message, bounded before it enters the map. */
function assistantText(event: Record<string, unknown>): string | null {
  const data = isRecord(event.data) ? event.data : {}
  const message = isRecord(data.message) ? data.message : null
  const content = message?.content
  if (typeof content === 'string') {
    return Array.from(content).slice(0, 600).join('')
  }
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    parts.push(block.text)
  }
  const text = parts.join('\n\n').trim()
  return text.length === 0 ? null : Array.from(text).slice(0, 600).join('')
}

/** The first paragraph of a turn's ending output. */
export function firstParagraph(text: string): string {
  const [first = ''] = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)
  const trimmed = first.trim()
  return trimmed.length === 0 ? text.trim() : trimmed
}

/**
 * Strip the Markdown syntax from quoted model text.
 *
 * The body is one line in a system notification: headings, list markers,
 * tables, fences and emphasis markers only make it harder to read there.
 * Underscores inside words survive, because snake_case identifiers are common
 * in the quoted output and are not emphasis.
 */
export function plainText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // Fenced code: keep the code, drop the fence line.
      .replace(/^\s*```[^\n]*$/gm, '')
      // Images before links: `![alt](url)` would otherwise keep the `!`.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      // Headings, blockquotes, list bullets, task boxes and ordered markers.
      // Every leading match is horizontal whitespace only: `\s` would also
      // eat the blank line before the marker.
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
      .replace(/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/gm, '')
      .replace(/^[ \t]*[-*+][ \t]+/gm, '')
      .replace(/^[ \t]*\d{1,3}[.)][ \t]+/gm, '')
      // Horizontal rules and table separator rows.
      .replace(/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '')
      .replace(/^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm, '')
      // Table cell borders.
      .replace(/^[ \t]*\|[ \t]?/gm, '')
      .replace(/[ \t]?\|[ \t]*$/gm, '')
      .replace(/[ \t]*\|[ \t]*/g, ' ')
      // Inline code, bold, italic and strikethrough.
      .replace(/`+([^`\n]*)`+/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
      .replace(/~~([^~\n]+)~~/g, '$1')
      // Escaped punctuation is literal in Markdown.
      .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1')
      .trim()
  )
}

/** Remove a trailing colon from a quoted first paragraph. */
function trimTrailingColon(text: string): string {
  return text.replace(/[：:]$/u, '')
}

/**
 * Subscribe the notifier to session and subagent events for one plugin life.
 *
 * A failed notification is logged and dropped; it must not break the session
 * event bus for the next event.
 */
export function startSessions(
  ctx: SessionSource,
  notifier: Notifier,
  logger: LoggerLike,
  now: () => number = Date.now,
): void {
  const outputs = new Map<string, string>()
  const facts: SessionFacts = {
    get(name: string) {
      try {
        return ctx.get?.(name)
      } catch {
        return undefined
      }
    },
    lastOutput(sessionId: string) {
      return outputs.get(sessionId) ?? null
    },
  }
  const rememberOutput = (session: unknown, event: Record<string, unknown>): void => {
    const id = sessionIdOf(session)
    const text = assistantText(event)
    if (id === null || text === null) return
    if (!outputs.has(id) && outputs.size >= 128) {
      const oldest = outputs.keys().next().value
      if (oldest !== undefined) outputs.delete(oldest)
    }
    outputs.set(id, text)
  }
  const deliver = (intent: NotificationEvent | null): void => {
    if (intent === null) return
    void notifier.notify(buildNotification(intent)).catch((error: unknown) => {
      logger.error(
        { kind: intent.kind, error: error instanceof Error ? error.name : 'unknown' },
        'notification.failed',
      )
    })
  }

  interface TerminalCall {
    readonly kind: 'open' | 'close'
    readonly name?: string
    readonly type?: string
    readonly sessionId?: string
  }
  const terminalCalls = new Map<string, TerminalCall>()
  const terminalLabels = new Map<string, string>()

  const remember = <T>(map: Map<string, T>, key: string, value: T): void => {
    map.set(key, value)
    if (map.size <= 64) return
    const oldest = map.keys().next()
    if (!oldest.done) map.delete(oldest.value)
  }

  /** Ask facts waiting for their decision, keyed by approval request id. */
  const pendingApprovals = new Map<string, PendingApproval>()
  /** Question wording announced recently, keyed by session and text. */
  const recentQuestions = new Map<string, number>()

  /**
   * Record this prompt and report whether it was already recorded.
   *
   * `true` means an identical prompt was announced inside the dedupe window
   * and this event must stay silent: one question can arrive through both the
   * waterfall and the `run_code` dispatch.
   */
  const claimQuestion = (intent: NotificationEvent | null): boolean => {
    if (intent === null || intent.kind !== 'question') return false
    const timestamp = now()
    for (const [key, at] of recentQuestions) {
      if (timestamp - at > QUESTION_DEDUPE_MS) recentQuestions.delete(key)
    }
    const key = `${intent.sessionId ?? ''}\u0000${intent.detail ?? ''}`
    if (recentQuestions.has(key)) return true
    remember(recentQuestions, key, timestamp)
    return false
  }

  const trackTerminalCall = (data: Record<string, unknown>): void => {
    const name = stringOf(data.name)
    const callId = stringOf(data.callId)
    if (name === null || callId === null) return
    if (name !== 'terminal_open' && name !== 'terminal_close') return
    let args: Record<string, unknown> = {}
    if (typeof data.arguments === 'string') {
      try {
        const parsed: unknown = JSON.parse(data.arguments)
        if (isRecord(parsed)) args = parsed
      } catch {
        // A malformed call is not a notification.
      }
    }
    remember(terminalCalls, callId, {
      kind: name === 'terminal_open' ? 'open' : 'close',
      ...(stringOf(args.name) === null ? {} : { name: boundedText(stringOf(args.name) as string) }),
      ...(stringOf(args.type) === null ? {} : { type: boundedText(stringOf(args.type) as string) }),
      ...(stringOf(args.sessionId) === null
        ? {}
        : { sessionId: stringOf(args.sessionId) as string }),
    })
  }

  const terminalIntent = (
    session: unknown,
    data: Record<string, unknown>,
  ): NotificationEvent | null => {
    const message = isRecord(data.message) ? data.message : {}
    const source = isRecord(message.source) ? message.source : {}
    const callId = stringOf(source.callId) ?? stringOf(data.callId)
    if (callId === null) return null
    const call = terminalCalls.get(callId)
    if (call === undefined) return null
    terminalCalls.delete(callId)
    const text = toolResultText(data)
    const failed = message.isError === true
    if (call.kind === 'open') {
      if (failed || text === null) return null
      const parsed = parseTerminalOpen(text)
      const terminalId = parsed?.sessionId ?? call.sessionId ?? null
      if (terminalId === null) return null
      const label = boundedText(parsed?.name ?? call.name ?? terminalId)
      remember(terminalLabels, terminalId, label)
      return {
        ...factsOf(facts, session),
        kind: 'terminal',
        detail: terminalText(label, true),
        variant: 'success',
      }
    }

    const parsed = text === null ? null : parseTerminalClose(text)
    const terminalId = parsed?.sessionId ?? call.sessionId ?? null
    const label = boundedText(
      terminalId === null
        ? (call.name ?? '持久终端')
        : (terminalLabels.get(terminalId) ?? call.name ?? terminalId),
    )
    if (terminalId !== null) terminalLabels.delete(terminalId)
    const reason = failed ? '出错' : (parsed?.reason ?? '已终止')
    return {
      ...factsOf(facts, session),
      kind: 'terminal',
      detail: terminalText(label, false, reason),
      variant: 'failure',
    }
  }

  ctx.effect(() => {
    const offSession = ctx.on('session/event', (session, event) => {
      if (!isRecord(event)) return
      if (event.type === 'assistant/message') {
        rememberOutput(session, event)
        return
      }
      const data = isRecord(event.data) ? event.data : {}
      if (event.type === 'tool/call') {
        trackTerminalCall(data)
        return
      }
      if (event.type === 'approval/asked') {
        const id = stringOf(data.id)
        if (id !== null) {
          const reason = stringOf(data.reason)
          remember(pendingApprovals, id, {
            tool: stringOf(data.toolName) ?? '工具',
            reason: reason === null ? null : boundedText(reason),
            at: now(),
          })
        }
      }
      if (event.type === 'approval/decided') {
        deliver(deniedIntentFromDecision(session, data, pendingApprovals, now(), facts))
        return
      }
      if (event.type === 'tool/ptc-dispatch') {
        const question = questionIntentFromPtc(session, data, facts)
        if (claimQuestion(question)) return
        deliver(question)
        return
      }
      if (event.type === 'tool/result') {
        deliver(terminalIntent(session, data))
        return
      }
      deliver(intentFromSessionEvent(session, event, facts))
    })
    const offSubagent = ctx.on('subagent/end', (info) => {
      deliver(intentFromSubagentEnd(info, facts))
    })
    // The waterfall must keep running: this listener announces the prompt and
    // then hands the request to the page that renders it.
    // `global` is required: the question waterfall is dispatched with an
    // agent scope filter, and a root listener is skipped without it. `prepend`
    // keeps the observation ahead of the answerer that claims the request;
    // this listener always calls `next()`, so the page still answers.
    const offQuestions = ctx.on(
      'user-questions/request',
      (request, next) => {
        try {
          const question = questionIntentFromRequest(request, facts)
          if (!claimQuestion(question)) deliver(question)
        } catch {
          logger.warn({}, 'notification.question-failed')
        }
        return next()
      },
      { global: true, prepend: true },
    )
    return () => {
      offSession()
      offSubagent()
      offQuestions()
    }
  }, 'dsh-desktop-notify: session events')
}
