// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Browser notification permission prompt.
 *
 * DSH cannot request notification permission without a user gesture, and a
 * denied permission cannot be re-requested from script. This mirrors v2's
 * behaviour: show one modal while the permission is not `granted`, watch the
 * browser's PermissionStatus for changes, and close it as soon as the user
 * grants the permission. It is deliberately DOM-only; the plugin page owns the
 * settings form, this owns the prompt.
 *
 * The modal is built from the plugin's own classes (`styles.ts`), so it looks
 * the same whether or not a theme plugin such as dsh-claude-style is loaded.
 */

import type { ClientContext } from './dsh-ctx.ts'
import { ensureStyles } from './styles.ts'

/** What the browser currently allows. */
export type PermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

/** Options for the prompt; tests may replace the request function. */
export interface PermissionPromptOptions {
  readonly request?: () => Promise<PermissionState>
}

const PROMPT_ATTRIBUTE = 'data-ddn-permission-prompt'

/** Read the browser's current permission without touching storage. */
export function readPermissionState(): PermissionState {
  if (typeof Notification === 'undefined') return 'unsupported'
  switch (Notification.permission) {
    case 'granted':
      return 'granted'
    case 'denied':
      return 'denied'
    default:
      return 'default'
  }
}

function normalizePermission(value: string): PermissionState {
  if (value === 'granted') return 'granted'
  if (value === 'denied') return 'denied'
  return 'default'
}

/** Ask the browser for notification permission. */
export async function requestNotificationPermission(): Promise<PermissionState> {
  if (typeof Notification === 'undefined') return 'unsupported'
  try {
    return normalizePermission(await Notification.requestPermission())
  } catch {
    return readPermissionState()
  }
}

type PermissionListener = (state: PermissionState) => void

const listeners = new Set<PermissionListener>()
let watching = false
let watchedStatus: PermissionStatus | null = null
let lastState: PermissionState | null = null

function publish(state: PermissionState): void {
  lastState = state
  for (const listener of [...listeners]) {
    try {
      listener(state)
    } catch {
      // One consumer's failure must not freeze the shared watcher.
    }
  }
}

function refreshPermission(): void {
  const state = readPermissionState()
  if (state !== lastState) publish(state)
}

function onPermissionFocus(): void {
  refreshPermission()
}

function startPermissionWatch(): void {
  if (watching || typeof window === 'undefined' || typeof document === 'undefined') return
  watching = true
  lastState = readPermissionState()
  window.addEventListener('focus', onPermissionFocus)
  document.addEventListener('visibilitychange', onPermissionFocus)
  try {
    const permissions = navigator.permissions
    const descriptor = { name: 'notifications' } as unknown as PermissionDescriptor
    void permissions
      .query(descriptor)
      .then((result) => {
        if (!watching) return
        watchedStatus = result
        result.onchange = refreshPermission
        refreshPermission()
      })
      .catch(() => refreshPermission())
  } catch {
    refreshPermission()
  }
}

function stopPermissionWatch(): void {
  if (!watching) return
  watching = false
  if (typeof window !== 'undefined') window.removeEventListener('focus', onPermissionFocus)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onPermissionFocus)
  }
  if (watchedStatus !== null) watchedStatus.onchange = null
  watchedStatus = null
  lastState = null
}

/**
 * Share one PermissionStatus watcher between the indicator and the modal.
 * The listener receives the current state immediately, then every change.
 */
export function watchPermission(listener: PermissionListener): () => void {
  listeners.add(listener)
  startPermissionWatch()
  listener(readPermissionState())
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) stopPermissionWatch()
  }
}

function copyFor(state: PermissionState): {
  readonly title: string
  readonly detail: string
  readonly accept: string
  readonly cancel: string
} {
  if (state === 'denied') {
    return {
      title: '通知已被浏览器拒绝',
      detail: '请在地址栏的站点权限中把通知改为允许，然后刷新 DSH 页面。',
      accept: '知道了',
      cancel: '关闭',
    }
  }
  return {
    title: '开启桌面通知',
    detail: 'DSH 需要浏览器通知权限才能把提醒送到桌面。现在设置，或稍后在浏览器的站点权限里允许。',
    accept: '设置',
    cancel: '取消',
  }
}

/** Keep Tab inside the dialog while it is open. */
function trapTab(event: KeyboardEvent, dialog: HTMLElement): void {
  if (event.key !== 'Tab') return
  const focusable = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null)
  if (focusable.length === 0) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (first === undefined || last === undefined) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Install the prompt and its permission listener. The disposer removes the
 * modal, the PermissionStatus listener and every window listener.
 */
export function installPermissionPrompt(
  ctx: ClientContext,
  options: PermissionPromptOptions = {},
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  if (readPermissionState() === 'unsupported') return
  ensureStyles()

  const request = options.request ?? requestNotificationPermission
  let dismissed = false
  let mounted: {
    readonly root: HTMLDivElement
    readonly dialog: HTMLDivElement
    readonly accept: HTMLButtonElement
  } | null = null
  let previousFocus: Element | null = null
  let offWatch: (() => void) | null = null
  let disposed = false

  const close = (restoreFocus: boolean = true): void => {
    if (mounted === null) return
    mounted.root.remove()
    mounted = null
    if (restoreFocus) {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus()
      }
      previousFocus = null
    }
  }

  const render = (state: PermissionState): void => {
    if (disposed) return
    const copy = copyFor(state)

    const root = document.createElement('div')
    root.setAttribute(PROMPT_ATTRIBUTE, '1')
    root.setAttribute('data-ddn-ui', 'permission')
    root.className = 'ddn-overlay'

    const dialog = document.createElement('div')
    dialog.className = 'ddn-modal'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-labelledby', 'ddn-permission-title')
    dialog.setAttribute('aria-describedby', 'ddn-permission-detail')

    const title = document.createElement('h2')
    title.id = 'ddn-permission-title'
    title.className = 'ddn-modal__title'
    title.textContent = copy.title

    const detail = document.createElement('p')
    detail.id = 'ddn-permission-detail'
    detail.className = 'ddn-modal__body'
    detail.textContent = copy.detail

    const actions = document.createElement('div')
    actions.className = 'ddn-modal__actions'

    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ddn-btn ddn-btn--ghost'
    cancel.textContent = copy.cancel
    cancel.addEventListener('click', () => {
      dismissed = state !== 'granted'
      close()
    })

    const accept = document.createElement('button')
    accept.type = 'button'
    accept.className = 'ddn-btn ddn-btn--primary'
    accept.textContent = copy.accept
    accept.addEventListener('click', () => {
      if (state === 'denied') {
        close()
        return
      }
      close(false)
      void request().then((next) => {
        if (disposed) return
        if (next === 'granted') {
          dismissed = false
          close()
          return
        }
        dismissed = false
        render(next)
      })
    })

    actions.append(cancel, accept)
    dialog.append(title, detail, actions)
    root.append(dialog)
    document.body.append(root)
    mounted = { root, dialog, accept }
    if (previousFocus === null) previousFocus = document.activeElement
    accept.focus()
  }

  const show = (state: PermissionState): void => {
    if (disposed || state === 'granted' || state === 'unsupported') return
    if (mounted === null) render(state)
  }

  const applyState = (state: PermissionState): void => {
    if (disposed) return
    if (state === 'granted') {
      dismissed = false
      close()
      return
    }
    if (state === 'unsupported') {
      close()
      return
    }
    if (!dismissed) show(state)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (mounted === null) return
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissed = true
      close()
      return
    }
    trapTab(event, mounted.dialog)
  }

  document.addEventListener('keydown', onKeyDown)
  offWatch = watchPermission(applyState)

  ctx.effect(
    () => () => {
      disposed = true
      close(false)
      document.removeEventListener('keydown', onKeyDown)
      offWatch?.()
      offWatch = null
    },
    'dsh-desktop-notify: permission prompt',
  )
}
