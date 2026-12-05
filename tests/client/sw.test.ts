// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClientContext } from '../../src/client/dsh-ctx.ts'
import { deepLinkFor, openTarget } from '../../src/client/navigate.ts'
import {
  type NotificationRegistration,
  type ShowNotificationOptions,
  showDelivery,
} from '../../src/client/notify.ts'
import { handleNotificationClick, type NotificationClickPort } from '../../src/client/sw-click.ts'
import type {
  NavigateMessage,
  NotificationClickData,
  SwNotificationClickEvent,
  SwWindowClient,
} from '../../src/client/sw-types.ts'
import type { AckReport, Delivery } from '../../src/shared/contract.ts'

const ORIGIN = 'http://127.0.0.1:3080'
const DELIVERY_ID = 'd_0123456789abcdef'
const CLICK_ID = 'c_0000000000000001'
const DEEP_LINK = `${ORIGIN}/#dsh-notify=session%3Aabc-1`

afterEach(() => {
  vi.unstubAllGlobals()
})

const DELIVERY: Delivery = {
  deliveryId: DELIVERY_ID,
  target: { kind: 'session', sessionId: 'abc-1' },
  title: 'Build finished',
  body: 'The task completed.',
  tag: `ddn:${DELIVERY_ID}`,
  createdAtMs: 1_767_225_600_000,
  deepLink: DEEP_LINK,
}

interface TestWindow extends SwWindowClient {
  readonly messages: unknown[]
}

function makeWindow(url: string, focused = false): TestWindow {
  const messages: unknown[] = []
  return {
    url,
    focused,
    messages,
    focus: async () => undefined,
    postMessage: (message) => {
      messages.push(message)
    },
  }
}

interface ClickHarness {
  readonly port: NotificationClickPort
  readonly acks: AckReport[]
  readonly opened: string[]
  readonly focused: SwWindowClient[]
  readonly posted: { readonly window: SwWindowClient; readonly message: NavigateMessage }[]
}

function makePort(options: {
  windows?: readonly SwWindowClient[]
  focus?: (window: SwWindowClient) => Promise<boolean>
  post?: (window: SwWindowClient, message: NavigateMessage) => void
  open?: (url: string) => Promise<unknown>
  ack?: (report: AckReport) => Promise<void>
  now?: () => number
}): ClickHarness {
  const acks: AckReport[] = []
  const opened: string[] = []
  const focused: SwWindowClient[] = []
  const posted: { readonly window: SwWindowClient; readonly message: NavigateMessage }[] = []
  const port: NotificationClickPort = {
    matchAllWindows: async () => options.windows ?? [],
    focusWindow: async (window) => {
      focused.push(window)
      return await (options.focus ?? (async () => true))(window)
    },
    postMessage: (window, message) => {
      posted.push({ window, message })
      options.post?.(window, message)
    },
    openWindow: async (url) => {
      opened.push(url)
      return await (options.open ?? (async () => undefined))(url)
    },
    postAck: async (report) => {
      acks.push(report)
      await (options.ack ?? (async () => undefined))(report)
    },
    now: options.now ?? (() => 1_000),
  }
  return { port, acks, opened, focused, posted }
}

function clickData(clickId: string): NotificationClickData {
  return { deliveryId: DELIVERY_ID, clickId, target: 'session:abc-1', deepLink: DEEP_LINK }
}

function clickEvent(
  data: unknown,
  tag = `ddn:${DELIVERY_ID}`,
): { readonly event: SwNotificationClickEvent; readonly wasClosed: () => boolean } {
  let closed = false
  return {
    event: {
      notification: {
        tag,
        data,
        close: () => {
          closed = true
        },
      },
      waitUntil: () => undefined,
    },
    wasClosed: () => closed,
  }
}

describe('notification click orchestration', () => {
  it('given a same-origin window when clicked then it focuses that window and posts the target', async () => {
    const otherOrigin = makeWindow('http://127.0.0.1:9999/#/session/abc-1')
    const target = makeWindow(`${ORIGIN}/#/session/abc-1`)
    const harness = makePort({ windows: [otherOrigin, target] })
    const { event, wasClosed } = clickEvent(clickData(CLICK_ID))

    await handleNotificationClick(harness.port, event)

    expect(wasClosed()).toBe(true)
    expect(harness.focused).toHaveLength(1)
    expect(harness.focused[0]).toBe(target)
    expect(harness.opened).toEqual([])
    expect(harness.posted).toHaveLength(1)
    expect(harness.posted[0]?.window).toBe(target)
    expect(harness.posted[0]?.message).toEqual({
      type: 'ddn:navigate',
      clickId: CLICK_ID,
      deliveryId: DELIVERY_ID,
      target: 'session:abc-1',
    })
    // The page acks the real `openSession` outcome under this click id; a
    // worker ack here would win the host's idempotency check and hide it.
    expect(harness.acks).toEqual([])
  })

  it('given two same-origin windows when one is focused then it reuses that window', async () => {
    const first = makeWindow(`${ORIGIN}/#/session/first`)
    const active = makeWindow(`${ORIGIN}/#/session/active`, true)
    const harness = makePort({ windows: [first, active] })

    await handleNotificationClick(harness.port, clickEvent(clickData('c_0000000000000002')).event)

    expect(harness.focused).toHaveLength(1)
    expect(harness.focused[0]).toBe(active)
  })

  it('given no same-origin window when clicked then it opens the deep link and acks no-window', async () => {
    const harness = makePort({ windows: [makeWindow('http://127.0.0.1:9999/')] })

    await handleNotificationClick(harness.port, clickEvent(clickData('c_0000000000000003')).event)

    expect(harness.focused).toEqual([])
    expect(harness.posted).toEqual([])
    expect(harness.opened).toEqual([DEEP_LINK])
    expect(harness.acks).toEqual([
      {
        clickId: 'c_0000000000000003',
        deliveryId: DELIVERY_ID,
        entry: 'browser-sw',
        result: 'no-window',
        detail: 'session',
      },
    ])
  })

  it('given matchAll fails when clicked then it still opens the deep link', async () => {
    const harness = makePort({ windows: [] })
    const port: NotificationClickPort = {
      ...harness.port,
      matchAllWindows: async () => {
        throw new Error('clients unavailable')
      },
    }

    await handleNotificationClick(port, clickEvent(clickData('c_000000000000000c')).event)

    expect(harness.opened).toHaveLength(1)
    expect(harness.acks[0]?.result).toBe('no-window')
  })

  it('given a deep link outside http and https then the click is ignored', async () => {
    const harness = makePort({ windows: [] })
    const data = { ...clickData('c_000000000000000d'), deepLink: 'javascript:alert(1)' }
    const { event, wasClosed } = clickEvent(data)

    await handleNotificationClick(harness.port, event)

    expect(wasClosed()).toBe(false)
    expect(harness.acks).toEqual([])
    expect(harness.opened).toEqual([])
  })

  it('given the browser refuses focus when clicked then it still posts the target without an ack', async () => {
    const target = makeWindow(`${ORIGIN}/#/session/abc-1`)
    const harness = makePort({
      windows: [target],
      focus: async () => {
        throw new Error('focus needs a notification click')
      },
    })

    await handleNotificationClick(harness.port, clickEvent(clickData('c_0000000000000004')).event)

    expect(harness.posted).toHaveLength(1)
    expect(harness.acks).toEqual([])
  })

  it('given the window is gone when the message is posted then it acks focus-failed', async () => {
    const target = makeWindow(`${ORIGIN}/#/session/abc-1`)
    const harness = makePort({
      windows: [target],
      post: () => {
        throw new Error('client detached')
      },
    })

    await handleNotificationClick(harness.port, clickEvent(clickData('c_0000000000000005')).event)

    expect(harness.posted).toHaveLength(1)
    expect(harness.acks[0]?.result).toBe('focus-failed')
  })

  it('given the same clickId twice then only the first dispatch acts', async () => {
    const harness = makePort({ windows: [] })
    const data = clickData('c_0000000000000006')

    await handleNotificationClick(harness.port, clickEvent(data).event)
    await handleNotificationClick(harness.port, clickEvent(data).event)

    expect(harness.opened).toHaveLength(1)
    expect(harness.acks).toHaveLength(1)
  })

  it('given a notification with another plugin tag then it is ignored', async () => {
    const harness = makePort({ windows: [] })
    const { event, wasClosed } = clickEvent(clickData('c_0000000000000007'), 'other-plugin')

    await handleNotificationClick(harness.port, event)

    expect(wasClosed()).toBe(false)
    expect(harness.acks).toEqual([])
    expect(harness.opened).toEqual([])
  })

  it('given notification data outside the click contract then it is ignored', async () => {
    const harness = makePort({ windows: [] })
    const { event, wasClosed } = clickEvent({ deliveryId: DELIVERY_ID, clickId: 'not-a-click-id' })

    await handleNotificationClick(harness.port, event)

    expect(wasClosed()).toBe(false)
    expect(harness.acks).toEqual([])
  })

  it('given openWindow fails then it acks open-failed', async () => {
    const harness = makePort({
      windows: [],
      open: async () => {
        throw new Error('window blocked')
      },
    })

    await handleNotificationClick(harness.port, clickEvent(clickData('c_0000000000000009')).event)

    expect(harness.acks[0]?.result).toBe('open-failed')
  })

  it('given a targetless notification then it only closes the notification', async () => {
    const harness = makePort({ windows: [] })
    const { event, wasClosed } = clickEvent({
      deliveryId: DELIVERY_ID,
      clickId: 'c_000000000000000a',
      target: 'none',
      deepLink: `${ORIGIN}/#dsh-notify=none`,
    })

    await handleNotificationClick(harness.port, event)

    expect(wasClosed()).toBe(true)
    expect(harness.focused).toEqual([])
    expect(harness.opened).toEqual([])
    expect(harness.acks).toEqual([])
  })

  it('given the ack endpoint fails then the click still resolves', async () => {
    const harness = makePort({
      windows: [],
      ack: async () => {
        throw new Error('401')
      },
    })

    await expect(
      handleNotificationClick(harness.port, clickEvent(clickData('c_000000000000000b')).event),
    ).resolves.toBeUndefined()
    expect(harness.opened).toHaveLength(1)
  })
})

describe('deep link encoding', () => {
  it('given a session target then the wire form is percent-encoded once in the fragment', () => {
    expect(deepLinkFor(ORIGIN, { kind: 'session', sessionId: 'abc-1' })).toBe(
      'http://127.0.0.1:3080/#dsh-notify=session%3Aabc-1',
    )
  })

  it('given a page target then the fragment carries the page wire form', () => {
    expect(deepLinkFor(ORIGIN, { kind: 'page', page: 'plugins' })).toBe(
      'http://127.0.0.1:3080/#dsh-notify=page%3Aplugins',
    )
  })

  it('given a url target then its percent-encoding is encoded again for the fragment', () => {
    expect(deepLinkFor(ORIGIN, { kind: 'url', url: 'https://example.com/' })).toBe(
      'http://127.0.0.1:3080/#dsh-notify=url%3Ahttps%253A%252F%252Fexample.com%252F',
    )
  })

  it('given an origin with a trailing slash then the link keeps a single slash', () => {
    expect(deepLinkFor(`${ORIGIN}/`, { kind: 'page', page: 'plugins' })).toBe(
      'http://127.0.0.1:3080/#dsh-notify=page%3Aplugins',
    )
  })
})

describe('target execution', () => {
  function clientContext(services: Record<string, unknown>): ClientContext {
    return {
      effect: () => () => undefined,
      get: (name) => services[name],
    }
  }

  it('given a session target and a ready workspace then it selects that session', () => {
    const selected: string[] = []
    const ctx = clientContext({
      uiWorkspace: {
        openSession: (sessionId: string) => {
          selected.push(sessionId)
        },
      },
    })

    expect(openTarget(ctx, { kind: 'session', sessionId: 'abc-1' })).toEqual({ ok: true })
    expect(selected).toEqual(['abc-1'])
  })

  it('given a session target before the workspace mounts then it reports not-ready', () => {
    expect(openTarget(clientContext({}), { kind: 'session', sessionId: 'abc-1' })).toEqual({
      ok: false,
      reason: 'not-ready',
    })
  })

  it('given the session is unknown to the client then it reports session-failed', () => {
    const ctx = clientContext({
      uiWorkspace: {
        openSession: () => {
          throw new Error('unknown session')
        },
      },
    })

    expect(openTarget(ctx, { kind: 'session', sessionId: 'gone' })).toEqual({
      ok: false,
      reason: 'session-failed',
    })
  })

  it('given the plugins page and the plugin manager service then it opens the list', () => {
    let opened = 0
    const ctx = clientContext({
      pluginNavigation: {
        openList: () => {
          opened += 1
        },
      },
    })

    expect(openTarget(ctx, { kind: 'page', page: 'plugins' })).toEqual({ ok: true })
    expect(opened).toBe(1)
  })

  it('given the plugins page without the plugin manager service then it reports no-page-api', () => {
    expect(openTarget(clientContext({}), { kind: 'page', page: 'plugins' })).toEqual({
      ok: false,
      reason: 'no-page-api',
    })
  })

  it('given the settings-plugins page then it reports no-page-api without opening the plugins list', () => {
    let opened = 0
    const ctx = clientContext({
      pluginNavigation: {
        openList: () => {
          opened += 1
        },
      },
    })

    expect(openTarget(ctx, { kind: 'page', page: 'settings-plugins' })).toEqual({
      ok: false,
      reason: 'no-page-api',
    })
    expect(opened).toBe(0)
  })

  it('given an external url target then it opens a new window without an opener', () => {
    const calls: { readonly url: string; readonly target: string; readonly features: string }[] = []
    vi.stubGlobal('window', {
      open: (url: string, target: string, features: string) => {
        calls.push({ url, target, features })
        return null
      },
    })

    expect(
      openTarget(clientContext({}), { kind: 'url', url: 'https://example.com/a?b=1' }),
    ).toEqual({
      ok: true,
    })
    expect(calls).toEqual([
      { url: 'https://example.com/a?b=1', target: '_blank', features: 'noopener' },
    ])
  })

  it('given no browser window then an external url target reports no-window', () => {
    expect(openTarget(clientContext({}), { kind: 'url', url: 'https://example.com/' })).toEqual({
      ok: false,
      reason: 'no-window',
    })
  })
})

describe('notification presentation', () => {
  interface ShowCall {
    readonly title: string
    readonly options: ShowNotificationOptions
  }

  function fakeRegistration(): {
    readonly registration: NotificationRegistration
    readonly calls: ShowCall[]
  } {
    const calls: ShowCall[] = []
    return {
      calls,
      registration: {
        showNotification: async (title, options) => {
          calls.push({ title, options })
        },
      },
    }
  }

  it('given the permission is denied then it reports permission-denied without showing', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    const { registration, calls } = fakeRegistration()

    expect(await showDelivery(registration, DELIVERY)).toEqual({
      shown: false,
      reason: 'permission-denied',
    })
    expect(calls).toEqual([])
  })

  it('given the permission was never asked then it reports permission-default', async () => {
    vi.stubGlobal('Notification', { permission: 'default' })
    const { registration, calls } = fakeRegistration()

    expect(await showDelivery(registration, DELIVERY)).toEqual({
      shown: false,
      reason: 'permission-default',
    })
    expect(calls).toEqual([])
  })

  it('given the browser has no Notification API then it reports unsupported', async () => {
    vi.stubGlobal('Notification', undefined)
    const { registration, calls } = fakeRegistration()

    expect(await showDelivery(registration, DELIVERY)).toEqual({
      shown: false,
      reason: 'unsupported',
    })
    expect(calls).toEqual([])
  })

  it('given permission when showing a delivery then the tag and the click data follow the contract', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    const { registration, calls } = fakeRegistration()

    expect(await showDelivery(registration, DELIVERY)).toEqual({ shown: true })

    const [call] = calls
    expect(call?.title).toBe('Build finished')
    expect(call?.options.body).toBe('The task completed.')
    expect(call?.options.tag).toBe(DELIVERY.tag)
    expect(call?.options.renotify).toBe(false)
    const data = call?.options.data as NotificationClickData | undefined
    expect(Object.keys(data ?? {}).sort()).toEqual(['clickId', 'deepLink', 'deliveryId', 'target'])
    expect(data?.deliveryId).toBe(DELIVERY_ID)
    expect(data?.target).toBe('session:abc-1')
    expect(data?.deepLink).toBe(DEEP_LINK)
    expect(data?.clickId).toMatch(/^c_[0-9a-f]{16}$/)
  })

  it('given two deliveries with the same tag then both keep that tag so the browser replaces the notification', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    const { registration, calls } = fakeRegistration()

    await showDelivery(registration, DELIVERY)
    await showDelivery(registration, { ...DELIVERY, title: 'Build finished again' })

    expect(calls.map((call) => call.options.tag)).toEqual([DELIVERY.tag, DELIVERY.tag])
  })

  it('given showNotification rejects then it reports show-failed', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    const registration: NotificationRegistration = {
      showNotification: async () => {
        throw new Error('not allowed')
      },
    }

    expect(await showDelivery(registration, DELIVERY)).toEqual({
      shown: false,
      reason: 'show-failed',
    })
  })
})
