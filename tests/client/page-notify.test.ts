// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import {
  createPageNotifier,
  type PageNotificationCtor,
  pageLaneUnavailable,
} from '../../src/client/page-notify.ts'
import type { Delivery } from '../../src/shared/contract.ts'

const delivery: Delivery = {
  deliveryId: 'd_0123456789abcdef',
  target: { kind: 'session', sessionId: 'session-a' },
  title: '回复已完成',
  body: '当前会话的本轮回复已完成。',
  tag: 'ddn:d_0123456789abcdef',
  createdAtMs: 1,
  deepLink: 'http://127.0.0.1:3080/#dsh-notify=session%3Asession-a',
}

class FakeNotification {
  static readonly instances: FakeNotification[] = []
  onclick: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false

  constructor(
    readonly title: string,
    readonly options: { body: string; tag: string; silent: boolean },
  ) {
    FakeNotification.instances.push(this)
  }

  close(): void {
    this.closed = true
    this.onclose?.()
  }

  click(): void {
    this.onclick?.()
  }
}

function ctor(): PageNotificationCtor {
  return FakeNotification as unknown as PageNotificationCtor
}

describe('createPageNotifier', () => {
  it('shows a page notification and routes its click through focus and activation', () => {
    FakeNotification.instances.length = 0
    const focus = vi.fn()
    const onActivate = vi.fn()
    const notifier = createPageNotifier({
      ctor: ctor(),
      permission: () => 'granted',
      focus,
      onActivate,
    })

    const result = notifier.show(delivery)
    expect(result.shown).toBe(true)
    const notification = FakeNotification.instances[0]
    expect(notification?.title).toBe(delivery.title)
    expect(notification?.options).toEqual({
      body: delivery.body,
      tag: delivery.tag,
      silent: false,
    })

    notification?.click()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(onActivate).toHaveBeenCalledWith(delivery, (result as { clickId: string }).clickId)
    expect(notification?.closed).toBe(true)
    expect(notifier.active).toBe(0)
  })

  it('reports permission states without constructing a notification', () => {
    FakeNotification.instances.length = 0
    const notifier = createPageNotifier({
      ctor: ctor(),
      permission: () => 'default',
      focus: () => undefined,
      onActivate: () => undefined,
    })
    expect(notifier.show(delivery)).toEqual({ shown: false, reason: 'permission-default' })
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('reports a constructor failure and keeps the page alive', () => {
    const Throwing = function Throwing(): void {
      throw new Error('denied by platform')
    } as unknown as PageNotificationCtor
    const notifier = createPageNotifier({
      ctor: Throwing,
      permission: () => 'granted',
      focus: () => undefined,
      onActivate: () => undefined,
    })
    expect(notifier.show(delivery)).toEqual({ shown: false, reason: 'show-failed' })
    expect(notifier.active).toBe(0)
  })

  it('treats a missing surface or a constructor failure as unusable', () => {
    expect(pageLaneUnavailable('show-failed')).toBe(true)
    expect(pageLaneUnavailable('unsupported')).toBe(true)
    expect(pageLaneUnavailable('permission-denied')).toBe(false)
    expect(pageLaneUnavailable('permission-default')).toBe(false)
  })

  it('evicts the oldest notification at the active bound and closes all on demand', () => {
    FakeNotification.instances.length = 0
    const notifier = createPageNotifier({
      ctor: ctor(),
      permission: () => 'granted',
      focus: () => undefined,
      onActivate: () => undefined,
      maxActive: 1,
    })
    notifier.show(delivery)
    notifier.show({ ...delivery, deliveryId: 'd_1111111111111111' })
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(notifier.active).toBe(1)
    notifier.closeAll()
    expect(notifier.active).toBe(0)
  })
})
