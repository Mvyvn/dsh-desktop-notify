// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The plugin page's own configuration form (the v2 `plugins.bundle.config`
 * seat). The page supplies the plugin switch and title; this form owns the
 * notification settings, the per-kind switches, and the permission status.
 *
 * Writes go through `ctx.configForms.get(entryId)` or the page-supplied form.
 * The fields are volatile, so the notifier observes a write without a remount.
 * All styling lives in `styles.ts`; this file only composes class names so the
 * page stays correct with or without dsh-claude-style installed.
 */

import type { FirefoxPrefSnapshot } from '../shared/contract.ts'
import {
  type KindSetting,
  NOTIFICATION_KINDS,
  type NotificationKind,
  normalizeKindSettings,
  type SilenceMode,
} from '../shared/kinds.ts'
import {
  type ClientContext,
  type ConfigFormLike,
  type ConfigFormSnapshotLike,
  type SlotsLike,
  serviceOf,
} from './dsh-ctx.ts'
import { changeFirefoxPref, isFirefoxOnWindows, readFirefoxPref } from './firefox-pref.ts'
import {
  type PermissionState,
  readPermissionState,
  requestNotificationPermission,
  watchPermission,
} from './permission-prompt.ts'
import { ensureStyles } from './styles.ts'

/** The bundle key used by the Plugin Manager page. */
const PACKAGE_NAME = '@yunaxis/dsh-desktop-notify'

/** Config namespaces to try, most specific first. */
const CONFIG_IDS = ['include:desktop-notify', 'desktop-notify', PACKAGE_NAME] as const

/** The subset of React this form drives. */
export interface ReactLike {
  createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
  useEffect(effect: () => undefined | (() => void), dependencies?: readonly unknown[]): void
  useRef<T>(initial: T): { current: T }
}

/** The page-provided config form face (the preferred source in 0.2.2). */
interface PageFormLike {
  readonly state: ConfigFormSnapshotLike
  readonly mutate: (
    operations: readonly {
      readonly op: 'set'
      readonly path: readonly string[]
      readonly value: unknown
    }[],
    revision?: number,
  ) => Promise<boolean>
}

/** Construction seam; tests and the shell pass React. */
export interface SettingsUiOptions {
  readonly react: ReactLike
}

const KIND_LABELS: Record<NotificationKind, string> = {
  startup: '插件启动简报',
  'turn-end': '会话任务',
  terminal: '持久终端',
  'approval-asked': '审批请求',
  question: '等待回答',
  denied: '操作被拒绝',
  'job-settled': '后台任务',
  'team-task': '团队任务',
  'compaction-end': '上下文压缩',
  'subagent-end': '子代理',
  'goal-changed': '目标状态',
  schedule: '定时任务',
}

const KIND_HINTS: Record<NotificationKind, string> = {
  startup: '插件加载简报，打开侧边栏插件页',
  'turn-end': '一轮回复结束',
  terminal: '持久终端启动或终止',
  'approval-asked': '有工具操作等待你批准',
  question: '需要你回答提问时',
  denied: '操作未获批准，含自动拒绝',
  'job-settled': '后台命令或任务结算',
  'team-task': '共享任务状态变化',
  'compaction-end': '上下文压缩完成',
  'subagent-end': '子代理运行结束',
  'goal-changed': '目标完成或阻塞',
  schedule: '定时任务被触发',
}

const SILENCE_LABELS: Record<SilenceMode, string> = {
  session: '聚焦对应会话时静默',
  tab: '聚焦DSH页面时静默',
  never: '从不静默',
}

const SILENCE_OPTIONS: readonly { readonly value: SilenceMode; readonly label: string }[] = [
  { value: 'session', label: SILENCE_LABELS.session },
  { value: 'tab', label: SILENCE_LABELS.tab },
  { value: 'never', label: SILENCE_LABELS.never },
]

/** Last Firefox preference snapshot, reused when the page remounts. */
let cachedFirefoxPref: FirefoxPrefSnapshot | null = null

function permissionText(state: PermissionState): string {
  switch (state) {
    case 'granted':
      return '已开启'
    case 'denied':
      return '浏览器已拒绝；请在站点权限中允许'
    case 'default':
      return '尚未申请'
    case 'unsupported':
      return '当前浏览器不支持通知'
  }
}

function permissionLabel(state: PermissionState): string {
  switch (state) {
    case 'granted':
      return '已授权'
    case 'denied':
    case 'default':
      return '未授权'
    case 'unsupported':
      return '不支持'
  }
}

function permissionTone(state: PermissionState): 'ok' | 'warn' | 'error' {
  if (state === 'granted') return 'ok'
  if (state === 'default') return 'warn'
  return 'error'
}

function normalizedTypes(value: Readonly<Record<string, unknown>>): readonly KindSetting[] {
  const fallback = value.silence
  const silence: SilenceMode =
    fallback === 'tab' || fallback === 'never' || fallback === 'session' ? fallback : 'session'
  return normalizeKindSettings(value.types, silence)
}

/**
 * The host value behind one switch or kind list.
 *
 * The form stores booleans with a default and kinds as a normalized list, so a
 * raw `value[field]` comparison would not match what the control shows.
 */
function hostValueOf(field: string, value: Readonly<Record<string, unknown>>): unknown {
  switch (field) {
    case 'types':
      return normalizedTypes(value)
    case 'browser':
      return value.browser !== false
    case 'native':
      return value.native !== false
    case 'debug':
      return value.debug === true
    case 'api':
      return value.api !== false
    default:
      return value[field]
  }
}

/** Structural comparison for the small JSON-shaped settings values. */
function sameSetting(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

/** Drop the named fields from an optimistic override map. */
function withoutSettings(
  current: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  let changed = false
  const copy = { ...current }
  for (const key of keys) {
    if (!(key in copy)) continue
    delete copy[key]
    changed = true
  }
  return changed ? copy : current
}

/** Stable identity of a form wrapper, when the shell exposes one. */
function formKey(form: ConfigFormLike): string {
  return form.namespace ?? form.id ?? form.name ?? ''
}

/** Return a new kind list with one row patched; never mutate the snapshot. */
export function applyKindPatch(
  types: readonly KindSetting[],
  kind: NotificationKind,
  patch: Partial<Omit<KindSetting, 'kind'>>,
): readonly KindSetting[] {
  return types.map((row) =>
    row.kind === kind
      ? { ...row, ...patch, ...(kind === 'startup' ? { silence: 'never' as const } : {}) }
      : row,
  )
}

/**
 * Register the plugin-page form once. Returns false when the shell has no slot
 * service or no config form, so the page simply omits the form rather than
 * rendering a dead control.
 */
export function registerSettingsUi(ctx: ClientContext, options: SettingsUiOptions): boolean {
  const slots: SlotsLike | undefined = ctx.slots
  const forms =
    ctx.configForms ?? serviceOf<{ get(id: string): ConfigFormLike }>(ctx, 'configForms')
  if (slots === undefined || forms === undefined) return false
  ensureStyles()
  const React = options.react

  function resolveForm(): ConfigFormLike | null {
    let fallback: ConfigFormLike | null = null
    for (const id of CONFIG_IDS) {
      try {
        const candidate = forms === undefined ? null : forms.get(id)
        if (candidate === null) continue
        fallback ??= candidate
        if (candidate.getSnapshot().status !== 'unavailable') return candidate
      } catch {}
    }
    return fallback
  }

  function Chevron(): unknown {
    return React.createElement(
      'svg',
      {
        className: 'ddn-select__chevron',
        width: 10,
        height: 10,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
      React.createElement('path', {
        d: 'M4 6l4 4 4-4',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
    )
  }

  function Switch(props: {
    readonly field: string
    readonly label: string
    readonly checked: boolean
    readonly busyKey?: string
    readonly writable: boolean
    readonly busy: string | null
    readonly onChange: (next: boolean) => void
  }): unknown {
    const on = props.checked === true
    const key = props.busyKey ?? props.field
    const locked = !props.writable
    const saving = props.busy === key
    return React.createElement(
      'button',
      {
        type: 'button',
        className: 'ddn-switch',
        role: 'switch',
        'aria-checked': on ? 'true' : 'false',
        'aria-label': props.label,
        'data-ddn-setting': props.field,
        disabled: locked,
        onClick: () => {
          if (locked || saving) return
          props.onChange(!on)
        },
      },
      React.createElement('span', { className: 'ddn-switch__knob' }),
    )
  }

  function Row(props: {
    readonly label: string
    readonly hint?: string
    readonly control?: unknown
    readonly right?: unknown
    readonly disabled: boolean
  }): unknown {
    return React.createElement(
      'div',
      {
        className: 'ddn-row',
        'data-ddn-disabled': props.disabled ? 'true' : 'false',
      },
      React.createElement(
        'div',
        { className: 'ddn-row__text' },
        React.createElement('span', { className: 'ddn-row__label' }, props.label),
        props.hint === undefined
          ? null
          : React.createElement('span', { className: 'ddn-row__hint' }, props.hint),
      ),
      React.createElement(
        'div',
        { className: 'ddn-row__control' },
        props.control ?? null,
        props.right ?? null,
      ),
    )
  }

  function SelectMenu(props: {
    readonly field: string
    readonly label: string
    readonly value: SilenceMode
    readonly busyKey?: string
    readonly writable: boolean
    readonly busy: string | null
    readonly onChange: (next: SilenceMode) => void
  }): unknown {
    const [open, setOpen] = React.useState(false)
    const [active, setActive] = React.useState(() =>
      Math.max(
        0,
        SILENCE_OPTIONS.findIndex((option) => option.value === props.value),
      ),
    )
    const wrap = React.useRef<HTMLDivElement | null>(null)
    const trigger = React.useRef<HTMLButtonElement | null>(null)
    const items = React.useRef<(HTMLButtonElement | null)[]>([])
    const locked = !props.writable
    const saving = props.busy === (props.busyKey ?? props.field)

    React.useEffect(() => {
      if (!open) return undefined
      const onPointer = (event: PointerEvent): void => {
        const root = wrap.current
        if (root === null || event.target === null) return
        if (root.contains(event.target as Node)) return
        setOpen(false)
      }
      document.addEventListener('pointerdown', onPointer)
      return () => document.removeEventListener('pointerdown', onPointer)
    }, [open])

    React.useEffect(() => {
      if (!open) return
      setActive(
        Math.max(
          0,
          SILENCE_OPTIONS.findIndex((option) => option.value === props.value),
        ),
      )
    }, [open])

    React.useEffect(() => {
      if (!open) return
      const item = items.current[active]
      if (item !== null && item !== undefined) item.focus()
    }, [open, active])

    const choose = (next: SilenceMode): void => {
      setOpen(false)
      trigger.current?.focus()
      if (next !== props.value) props.onChange(next)
    }

    const move = (delta: number): void => {
      const next = Math.min(SILENCE_OPTIONS.length - 1, Math.max(0, active + delta))
      setActive(next)
    }

    const menuId = `ddn-menu-${props.field.replace(/[^a-zA-Z0-9_-]/g, '-')}`

    return React.createElement(
      'div',
      {
        className: open ? 'ddn-menu-wrap ddn-menu-wrap--open' : 'ddn-menu-wrap',
        ref: wrap,
      },
      React.createElement(
        'button',
        {
          type: 'button',
          ref: trigger,
          className: 'ddn-select',
          'data-ddn-setting': props.field,
          'aria-label': props.label,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          'aria-controls': menuId,
          disabled: locked,
          onClick: () => {
            if (locked || saving) return
            setOpen((current) => !current)
          },
          onKeyDown: (event: KeyboardEvent) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setOpen(true)
            } else if (event.key === 'Escape') {
              setOpen(false)
            }
          },
        },
        React.createElement(
          'span',
          { className: 'ddn-select__value' },
          SILENCE_LABELS[props.value],
        ),
        React.createElement(Chevron),
      ),
      open
        ? React.createElement(
            'div',
            {
              className: 'ddn-menu',
              id: menuId,
              role: 'listbox',
              'aria-label': props.label,
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  move(1)
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  move(-1)
                } else if (event.key === 'Home') {
                  event.preventDefault()
                  setActive(0)
                } else if (event.key === 'End') {
                  event.preventDefault()
                  setActive(SILENCE_OPTIONS.length - 1)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setOpen(false)
                  trigger.current?.focus()
                } else if (event.key === 'Tab') {
                  setOpen(false)
                }
              },
            },
            SILENCE_OPTIONS.map((option, index) =>
              React.createElement(
                'button',
                {
                  key: option.value,
                  ref: (element: HTMLButtonElement | null) => {
                    items.current[index] = element
                  },
                  type: 'button',
                  className: 'ddn-menu__item',
                  role: 'option',
                  'aria-selected': option.value === props.value ? 'true' : 'false',
                  tabIndex: index === active ? 0 : -1,
                  onClick: () => choose(option.value),
                  onKeyDown: (event: KeyboardEvent) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      choose(option.value)
                    }
                  },
                },
                React.createElement('span', { className: 'ddn-menu__label' }, option.label),
                option.value === props.value
                  ? React.createElement(
                      'span',
                      { className: 'ddn-menu__check', 'aria-hidden': 'true' },
                      React.createElement(
                        'svg',
                        { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none' },
                        React.createElement('path', {
                          d: 'M3.5 8.5l3 3 6-7',
                          stroke: 'currentColor',
                          strokeWidth: 1.6,
                          strokeLinecap: 'round',
                          strokeLinejoin: 'round',
                        }),
                      ),
                    )
                  : null,
              ),
            ),
          )
        : null,
    )
  }

  function Settings(props: { readonly view?: string; readonly form?: PageFormLike }): unknown {
    const [fullSnapshot, setFullSnapshot] = React.useState<ConfigFormSnapshotLike | null>(null)
    const [lastReady, setLastReady] = React.useState<ConfigFormSnapshotLike | null>(null)
    const [permission, setPermission] = React.useState<PermissionState>(readPermissionState)
    const [firefox, setFirefox] = React.useState<FirefoxPrefSnapshot | null>(cachedFirefoxPref)
    const [firefoxBusy, setFirefoxBusy] = React.useState(false)
    const [firefoxError, setFirefoxError] = React.useState<string | null>(null)
    const [busy, setBusy] = React.useState<string | null>(null)
    const [error, setError] = React.useState<string | null>(null)
    const [optimistic, setOptimistic] = React.useState<Record<string, unknown>>({})
    const [, bumpForm] = React.useState(0)
    const formRef = React.useRef<ConfigFormLike | null>(null)

    if (props.form === undefined) {
      const candidate = resolveForm()
      const cached = formRef.current
      if (candidate !== null) {
        if (cached === null) {
          formRef.current = candidate
        } else {
          const same = formKey(cached) === formKey(candidate)
          if (!same || cached.getSnapshot().status === 'unavailable') formRef.current = candidate
        }
      }
    }
    const fullForm = props.form === undefined ? formRef.current : null

    React.useEffect(() => {
      if (props.form !== undefined) return undefined
      return ctx.on('internal/service', (name) => {
        if (name === 'configForms') bumpForm((value) => value + 1)
      })
    }, [])

    React.useEffect(() => {
      if (fullForm === null) return undefined
      const read = (): void => {
        try {
          const next = fullForm.getSnapshot()
          // A write may transiently report `loading`; replacing the whole form
          // with a spinner makes every control flicker and go unusable.
          if (next.status === 'loading') return
          setFullSnapshot(next)
          if (next.status === 'ready') setLastReady(next)
        } catch {
          setFullSnapshot(null)
        }
      }
      read()
      const off = fullForm.subscribe(read)
      return typeof off === 'function' ? off : undefined
    }, [fullForm])

    React.useEffect(() => {
      const next = props.form?.state
      if (next?.status === 'ready') setLastReady(next)
    }, [props.form?.state])

    React.useEffect(() => {
      return watchPermission(setPermission)
    }, [])

    React.useEffect(() => {
      if (!isFirefoxOnWindows()) return undefined
      let active = true
      void readFirefoxPref().then((next) => {
        if (!active) return
        if (next === null) {
          const unavailable: FirefoxPrefSnapshot = {
            available: false,
            writable: false,
            local: true,
            profile: null,
            configured: false,
            managed: false,
            value: null,
            reason: null,
          }
          cachedFirefoxPref = unavailable
          setFirefox(unavailable)
          setFirefoxError('无法读取 Firefox 配置。')
          return
        }
        cachedFirefoxPref = next
        setFirefox(next)
      })
      return () => {
        active = false
      }
    }, [])

    const incoming = props.form?.state ?? fullSnapshot
    const snapshot =
      incoming?.status === 'ready'
        ? incoming
        : fullSnapshot?.status === 'ready'
          ? fullSnapshot
          : lastReady
    const baseline = React.useRef<Record<string, unknown>>({})

    /**
     * Drop an optimistic override once the host value it was written against
     * has changed.
     *
     * A switch stays optimistic only while the form still reports the value the
     * write started from. When the host snapshot moves — this tab's write
     * landing or another tab changing the same field — the snapshot is the
     * authority and the override is removed. Without this, a successful write
     * would mask every later change for the rest of the page's life.
     */
    React.useEffect(() => {
      if (snapshot === null || snapshot === undefined || snapshot.status !== 'ready') return
      const known = baseline.current
      const keys = Object.keys(known)
      if (keys.length === 0) return
      const host = snapshot.value ?? {}
      const stale = keys.filter(
        (key) => !(key in optimistic) || !sameSetting(hostValueOf(key, host), known[key]),
      )
      if (stale.length === 0) return
      for (const key of stale) delete known[key]
      setOptimistic((current) => withoutSettings(current, stale))
    }, [snapshot, optimistic])

    if (props.view === 'summary') {
      return React.createElement('span', { className: 'ddn-hint' }, '桌面通知设置')
    }

    if (snapshot === null || snapshot === undefined) {
      return React.createElement(
        'div',
        { className: 'ddn-hint' },
        fullForm === null ? '配置服务尚未就绪；稍后重新打开插件页。' : '正在读取配置…',
      )
    }
    if (incoming?.status === 'unavailable' && lastReady === null) {
      return React.createElement('div', { className: 'ddn-hint' }, '当前配置不可写。')
    }

    const value = snapshot.value ?? {}
    const writable = snapshot.writable === true && incoming?.status !== 'unavailable'
    const types = (optimistic.types as readonly KindSetting[] | undefined) ?? normalizedTypes(value)
    const browserConfiguredOn =
      typeof optimistic.browser === 'boolean' ? optimistic.browser : value.browser !== false
    const nativeOn =
      typeof optimistic.native === 'boolean' ? optimistic.native : value.native !== false
    const debugOn = typeof optimistic.debug === 'boolean' ? optimistic.debug : value.debug === true
    const apiOn = typeof optimistic.api === 'boolean' ? optimistic.api : value.api !== false
    const firefoxGate = firefox?.writable === true && firefox?.configured === false
    const browserBlocked = permission !== 'granted' || firefoxGate
    const browserOn = browserConfiguredOn && !browserBlocked
    const channelTone = browserBlocked
      ? 'warn'
      : browserOn && nativeOn
        ? 'ok'
        : browserOn || nativeOn
          ? 'warn'
          : 'error'
    const channelLabel = browserBlocked
      ? permission !== 'granted'
        ? '权限不足，禁用浏览器通知'
        : 'Firefox 兼容性未完成，禁用浏览器通知'
      : browserOn && nativeOn
        ? '双通知管线运行正常'
        : browserOn
          ? '仅浏览器通知，网页关闭后无通知'
          : nativeOn
            ? '仅原生通知无精确跳转'
            : '通知通道已全部关闭'

    const write = (
      field: string,
      next: unknown,
      busyKey: string = field,
      optimisticKey: string = field,
    ): void => {
      setBusy(busyKey)
      setError(null)
      const clear = (): void => {
        setBusy((current) => (current === busyKey ? null : current))
      }
      const revert = (): void => {
        delete baseline.current[optimisticKey]
        setOptimistic((current) => {
          if (!(optimisticKey in current)) return current
          const copy = { ...current }
          delete copy[optimisticKey]
          return copy
        })
      }
      const operation =
        props.form === undefined
          ? fullForm?.set(field, next)
          : props.form.mutate(
              [{ op: 'set', path: [field], value: next }],
              props.form.state.revision,
            )
      if (operation === undefined) {
        clear()
        revert()
        setError('配置服务尚未就绪。')
        return
      }
      void operation.then(
        (ok) => {
          clear()
          if (!ok) {
            revert()
            setError('保存被宿主拒绝，请重试。')
          }
        },
        () => {
          clear()
          revert()
          setError('保存失败，请检查插件状态。')
        },
      )
    }

    const setSwitch = (field: string, next: boolean): void => {
      baseline.current[field] = hostValueOf(field, value)
      setOptimistic((current) => ({ ...current, [field]: next }))
      write(field, next)
    }

    function setKind(kind: NotificationKind, patch: Partial<Omit<KindSetting, 'kind'>>): void {
      const next = applyKindPatch(types, kind, patch)
      baseline.current.types = hostValueOf('types', value)
      setOptimistic((current) => ({ ...current, types: next }))
      write('types', next, `types:${kind}`, 'types')
    }

    const permissionAction =
      permission === 'default'
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'ddn-btn ddn-btn--sm',
              onClick: () => {
                void requestNotificationPermission().then(setPermission)
              },
            },
            '申请',
          )
        : null

    const displayError =
      error ??
      firefoxError ??
      (incoming?.status === 'unavailable' ? '当前配置暂不可写，请稍后重试。' : null)

    const firefoxAction =
      firefox?.available === true && firefox.writable === true
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'ddn-btn ddn-btn--sm',
              title: '将写入 Firefox user.js 并重启 Firefox；未保存的页面可能丢失。',
              disabled: firefoxBusy,
              onClick: () => {
                const action = firefox.configured ? 'revert' : 'set'
                const verb = action === 'set' ? '设置' : '撤回设置'
                if (!window.confirm(`将${verb}并重启 Firefox，未保存的页面可能丢失。继续？`)) return
                const url = new URL(window.location.href)
                url.searchParams.delete('token')
                const reopenUrl = url.href
                setFirefoxBusy(true)
                setFirefoxError(null)
                void changeFirefoxPref(action, true, reopenUrl).then(
                  (next) => {
                    setFirefoxBusy(false)
                    if (next === null) {
                      setFirefoxError('请求中断；若 Firefox 已重启，请刷新页面确认状态。')
                      return
                    }
                    setFirefox(next)
                    cachedFirefoxPref = next
                    if (next.restart === 'failed') {
                      setFirefoxError('已写入，但自动重启 Firefox 失败，请手动重启。')
                    } else if (next.restart === 'unsupported') {
                      setFirefoxError('已写入，当前平台需手动重启 Firefox。')
                    } else if (next.restart === 'no-profile') {
                      setFirefoxError('未找到可用的 Firefox 配置，未重启。')
                    }
                  },
                  () => {
                    setFirefoxBusy(false)
                    setFirefoxError('写入 Firefox 配置失败。')
                  },
                )
              },
            },
            firefox.configured ? '撤回并重启' : '设置并重启',
          )
        : null

    const firefoxStatus =
      firefox === null
        ? { label: '读取中…', tone: 'warn' as const }
        : firefox.reason === 'not-windows'
          ? { label: '当前主机不是 Windows', tone: 'warn' as const }
          : firefox.reason === 'remote'
            ? { label: '浏览器与 DSH 不在同一设备', tone: 'warn' as const }
            : firefox.reason === 'no-profile'
              ? { label: '未找到默认配置', tone: 'warn' as const }
              : firefox.reason === 'user-js-symlink'
                ? { label: '符号链接，无法自动写入', tone: 'warn' as const }
                : firefox.reason === 'user-js-unreadable'
                  ? { label: '配置不可安全读取', tone: 'error' as const }
                  : firefox.available && firefox.writable
                    ? firefox.configured
                      ? { label: '已设置', tone: 'ok' as const }
                      : { label: '未设置', tone: 'warn' as const }
                    : { label: '不可用', tone: 'error' as const }

    return React.createElement(
      'div',
      {
        'data-ddn-ui': 'settings',
        'data-ddn-settings': '1',
        className: 'ddn-settings',
      },
      React.createElement(
        'section',
        { className: 'ddn-card' },
        React.createElement(
          'div',
          { className: 'ddn-card__head' },
          React.createElement('h3', { className: 'ddn-card__title' }, '全局通知配置'),
        ),
        React.createElement(
          'div',
          { className: 'ddn-status ddn-summary', 'aria-live': 'polite' },
          React.createElement('span', {
            className: 'ddn-status__dot',
            'data-tone': channelTone,
          }),
          React.createElement('span', { className: 'ddn-status__text' }, channelLabel),
        ),
        React.createElement(Row, {
          label: '浏览器通知',
          disabled: !writable || browserBlocked,
          control: React.createElement(Switch, {
            field: 'browser',
            label: '浏览器通知',
            checked: browserOn,
            writable: writable && !browserBlocked,
            busy,
            onChange: (next: boolean) => setSwitch('browser', next),
          }),
        }),
        React.createElement(Row, {
          label: '浏览器通知权限',
          disabled: false,
          right: React.createElement(
            'div',
            { className: 'ddn-status', title: permissionText(permission) },
            permissionAction,
            React.createElement('span', {
              className: 'ddn-status__dot',
              'data-tone': permissionTone(permission),
            }),
            React.createElement(
              'span',
              { className: 'ddn-status__text' },
              permissionLabel(permission),
            ),
          ),
        }),
        isFirefoxOnWindows() && firefox !== null && firefox.reason !== 'not-windows'
          ? React.createElement(Row, {
              label: 'Firefox 兼容性设置',
              disabled: false,
              right: React.createElement(
                'div',
                {
                  className: 'ddn-status',
                  title: firefox.writable
                    ? '写入 Firefox user.js，重启 Firefox 后生效。'
                    : '当前请求无法管理 Firefox 配置，详见状态说明。',
                },
                firefoxAction,
                React.createElement('span', {
                  className: 'ddn-status__dot',
                  'data-tone': firefoxStatus.tone,
                }),
                React.createElement('span', { className: 'ddn-status__text' }, firefoxStatus.label),
              ),
            })
          : null,
        React.createElement(Row, {
          label: '原生通知',
          disabled: !writable,
          control: React.createElement(Switch, {
            field: 'native',
            label: '原生通知',
            checked: nativeOn,
            writable,
            busy,
            onChange: (next: boolean) => setSwitch('native', next),
          }),
        }),
        React.createElement(Row, {
          label: '调试日志',
          disabled: !writable,
          control: React.createElement(Switch, {
            field: 'debug',
            label: '调试日志',
            checked: debugOn,
            writable,
            busy,
            onChange: (next: boolean) => setSwitch('debug', next),
          }),
        }),
        React.createElement(Row, {
          label: '对外 API',
          disabled: !writable,
          control: React.createElement(Switch, {
            field: 'api',
            label: '对外 API',
            checked: apiOn,
            writable,
            busy,
            onChange: (next: boolean) => setSwitch('api', next),
          }),
        }),
      ),
      React.createElement(
        'section',
        { className: 'ddn-card' },
        React.createElement(
          'div',
          { className: 'ddn-card__head' },
          React.createElement('h3', { className: 'ddn-card__title' }, '逐项通知配置'),
        ),
        React.createElement(
          'div',
          { className: 'ddn-kind-grid' },
          NOTIFICATION_KINDS.map((kind) => {
            const fixedNever = kind === 'startup'
            return React.createElement(
              'div',
              {
                className: 'ddn-kind',
                key: kind,
                'data-ddn-disabled': writable ? 'false' : 'true',
              },
              React.createElement(
                'span',
                { className: 'ddn-kind__label', title: KIND_HINTS[kind] },
                KIND_LABELS[kind],
              ),
              React.createElement(
                'div',
                { className: 'ddn-kind__controls' },
                React.createElement(Switch, {
                  field: `types.${kind}.enabled`,
                  label: `${KIND_LABELS[kind]}通知`,
                  checked: types.find((row) => row.kind === kind)?.enabled !== false,
                  busyKey: `types:${kind}`,
                  writable,
                  busy,
                  onChange: (next: boolean) => setKind(kind, { enabled: next }),
                }),
                React.createElement(SelectMenu, {
                  field: `types.${kind}.silence`,
                  label: `${KIND_LABELS[kind]}的静默档`,
                  value: fixedNever
                    ? 'never'
                    : (types.find((row) => row.kind === kind)?.silence ?? 'session'),
                  busyKey: `types:${kind}`,
                  writable: writable && !fixedNever,
                  busy,
                  onChange: (next: SilenceMode) => setKind(kind, { silence: next }),
                }),
              ),
            )
          }),
        ),
      ),
      displayError === null
        ? null
        : React.createElement('p', { className: 'ddn-error', role: 'alert' }, displayError),
    )
  }

  try {
    ctx.effect(
      () =>
        slots.inject('plugins.bundle.config', () =>
          slots.register(
            {
              name: 'plugins.bundle.config',
              key: PACKAGE_NAME,
              locale: 'dsh-desktop-notify',
            },
            Settings,
          ),
        ),
      'dsh-desktop-notify: settings page',
    )
  } catch {
    return false
  }
  return true
}
