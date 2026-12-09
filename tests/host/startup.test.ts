// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import type { NotificationIntent } from '../../src/domain/notification.ts'
import type { HostContext, LoggerLike } from '../../src/host/dsh.ts'
import type { Notifier } from '../../src/host/notifier.ts'
import { createStartupReporter, startupBody, summarizeUserPlugins } from '../../src/host/startup.ts'

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const plugins = [
  { entryId: 'e1', moduleName: 'user-one', enabled: true, fiberPhase: 'active' },
  { entryId: 'e2', moduleName: 'user-two', enabled: true, fiberPhase: 'failed' },
  { entryId: 'e3', moduleName: 'user-off', enabled: false, fiberPhase: null },
  { entryId: 'e4', moduleName: 'dshmarket', enabled: true, fiberPhase: 'active' },
  { entryId: 'e5', moduleName: 'shipped', enabled: true, fiberPhase: 'active' },
]

const bundles = [
  {
    name: 'user-bundle',
    installed: true,
    availability: 'profile',
    enabled: true,
    rows: [
      { entryId: 'e1', moduleName: 'user-one' },
      { entryId: 'e2', moduleName: 'user-two' },
    ],
  },
  {
    name: 'user-off-bundle',
    installed: true,
    availability: 'profile',
    enabled: false,
    rows: [{ entryId: 'e3', moduleName: 'user-off' }],
  },
  {
    name: 'user-disabled-missing',
    installed: true,
    availability: 'profile',
    enabled: false,
    rows: [{ entryId: 'e6', moduleName: 'missing' }],
  },
  {
    name: 'dshmarket',
    installed: true,
    availability: 'profile',
    enabled: true,
    rows: [{ entryId: 'e4', moduleName: 'dshmarket' }],
  },
  {
    name: 'shipped',
    installed: true,
    availability: 'installation',
    enabled: true,
    rows: [{ entryId: 'e5', moduleName: 'shipped' }],
  },
]

describe('startup inventory', () => {
  it('counts only user-installed bundle rows', () => {
    expect(summarizeUserPlugins(plugins, bundles)).toEqual({
      loaded: 2,
      abnormal: 1,
      disabled: 2,
      marketEnabled: true,
    })
  })

  it('omits the upgrade clause when the market count is unknown', () => {
    const summary = { loaded: 2, abnormal: 1, disabled: 1, marketEnabled: true }
    expect(startupBody(summary, 3)).toBe(
      '共有2个插件成功加载，1个插件运行异常，1个插件未启用，3个插件可升级',
    )
    expect(startupBody(summary, null)).toBe('共有2个插件成功加载，1个插件运行异常，1个插件未启用')
    expect(startupBody({ ...summary, marketEnabled: false }, 3)).toBe(
      '共有2个插件成功加载，1个插件运行异常，1个插件未启用',
    )
  })
})

describe('startup reporter', () => {
  it('sends one brief to the Plugins page after the inventory settles', async () => {
    const notify = vi.fn(async (_intent: NotificationIntent) => ({
      lane: 'native' as const,
      delivered: true,
    }))
    const ctx = {
      get: (name: string) =>
        name === 'pluginManager'
          ? {
              listPlugins: async () => plugins,
              listBundles: async () => bundles.filter((bundle) => bundle.name !== 'dshmarket'),
            }
          : undefined,
    } as unknown as HostContext
    const reporter = createStartupReporter({
      ctx,
      notifier: { notify } as unknown as Notifier,
      logger,
      once: false,
      settleMs: 0,
      updateWaitMs: 50,
    })
    reporter.start()
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    const intent = notify.mock.calls[0]?.[0] as NotificationIntent
    expect(intent.kind).toBe('startup')
    expect(intent.title).toBe('🚀 DSH 插件启动简报')
    expect(intent.body).toBe('共有1个插件成功加载，1个插件运行异常，2个插件未启用')
    expect(intent.target).toEqual({ kind: 'page', page: 'plugins' })
  })

  function manager(withMarket: boolean): HostContext {
    return {
      get: (name: string) =>
        name === 'pluginManager'
          ? {
              listPlugins: async () => plugins,
              listBundles: async () =>
                withMarket ? bundles : bundles.filter((bundle) => bundle.name !== 'dshmarket'),
            }
          : undefined,
    } as unknown as HostContext
  }

  function makeNotify() {
    return vi.fn(async (_intent: NotificationIntent) => ({
      lane: 'native' as const,
      delivered: true,
    }))
  }

  it('sends as soon as an early market report lands, without re-arming the wait', async () => {
    vi.useFakeTimers()
    try {
      const notify = makeNotify()
      const reporter = createStartupReporter({
        ctx: manager(true),
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 30,
        updateWaitMs: 10_000,
      })
      reporter.start()
      reporter.reportUpdatable(3)
      await vi.advanceTimersByTimeAsync(40)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).toContain(
        '3个插件可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the market on a desktop host too', async () => {
    vi.useFakeTimers()
    try {
      const notify = makeNotify()
      const reporter = createStartupReporter({
        ctx: manager(true),
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 50,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(notify).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).not.toContain(
        '可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends without the upgrade clause once the short wait expires', async () => {
    vi.useFakeTimers()
    try {
      const notify = makeNotify()
      const reporter = createStartupReporter({
        ctx: manager(true),
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 50,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(60)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).not.toContain(
        '可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends as soon as the page reports an unavailable market', async () => {
    vi.useFakeTimers()
    try {
      const notify = makeNotify()
      const reporter = createStartupReporter({
        ctx: manager(true),
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 50,
        marketWaitMs: 10_000,
        browserEnabled: () => true,
        hasPage: () => true,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(notify).not.toHaveBeenCalled()
      reporter.reportUpdatable(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).not.toContain(
        '可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends immediately when the report arrives during the wait', async () => {
    vi.useFakeTimers()
    try {
      const notify = makeNotify()
      const reporter = createStartupReporter({
        ctx: manager(true),
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 10_000,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(1)
      expect(notify).not.toHaveBeenCalled()
      reporter.reportUpdatable(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).toContain(
        '2个插件可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('startup page wait', () => {
  it('waits for the first page when the browser lane is on', async () => {
    vi.useFakeTimers()
    try {
      let open = false
      const notify = vi.fn(async (_intent: NotificationIntent) => ({
        lane: 'browser' as const,
        delivered: true,
      }))
      const reporter = createStartupReporter({
        ctx: {
          get: (name: string) =>
            name === 'pluginManager'
              ? {
                  listPlugins: async () => plugins,
                  listBundles: async () => bundles.filter((b) => b.name !== 'dshmarket'),
                }
              : undefined,
        } as unknown as HostContext,
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 1_000,
        browserEnabled: () => true,
        hasPage: () => open,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(20)
      expect(notify).not.toHaveBeenCalled()
      open = true
      reporter.pageAttached()
      await vi.advanceTimersByTimeAsync(10)
      expect(notify).toHaveBeenCalledTimes(1)
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits five seconds for a page by default', async () => {
    vi.useFakeTimers()
    try {
      const notify = vi.fn(async (_intent: NotificationIntent) => ({
        lane: 'native' as const,
        delivered: true,
      }))
      const reporter = createStartupReporter({
        ctx: {
          get: (name: string) =>
            name === 'pluginManager'
              ? { listPlugins: async () => plugins, listBundles: async () => bundles }
              : undefined,
        } as unknown as HostContext,
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        browserEnabled: () => true,
        hasPage: () => false,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(4_900)
      expect(notify).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(notify).toHaveBeenCalledTimes(1)
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('measures the market window from the page attach', async () => {
    vi.useFakeTimers()
    try {
      const notify = vi.fn(async (_intent: NotificationIntent) => ({
        lane: 'browser' as const,
        delivered: true,
      }))
      const reporter = createStartupReporter({
        ctx: {
          get: (name: string) =>
            name === 'pluginManager'
              ? { listPlugins: async () => plugins, listBundles: async () => bundles }
              : undefined,
        } as unknown as HostContext,
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 10_000,
        marketWaitMs: 400,
        browserEnabled: () => true,
        hasPage: () => false,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(100)
      expect(notify).not.toHaveBeenCalled()
      reporter.pageAttached()
      await vi.advanceTimersByTimeAsync(300)
      expect(notify).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(150)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).not.toContain(
        '可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not wait for a page when the browser lane is off', async () => {
    vi.useFakeTimers()
    try {
      const notify = vi.fn(async (_intent: NotificationIntent) => ({
        lane: 'native' as const,
        delivered: true,
      }))
      const reporter = createStartupReporter({
        ctx: {
          get: (name: string) =>
            name === 'pluginManager'
              ? {
                  listPlugins: async () => plugins,
                  listBundles: async () => bundles.filter((b) => b.name !== 'dshmarket'),
                }
              : undefined,
        } as unknown as HostContext,
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 1_000,
        browserEnabled: () => false,
        hasPage: () => false,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(20)
      expect(notify).toHaveBeenCalledTimes(1)
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('startup market wait', () => {
  it('waits past the page window for the page market check', async () => {
    vi.useFakeTimers()
    try {
      const notify = vi.fn(async (_intent: NotificationIntent) => ({
        lane: 'browser' as const,
        delivered: true,
      }))
      const reporter = createStartupReporter({
        ctx: {
          get: (name: string) =>
            name === 'pluginManager'
              ? { listPlugins: async () => plugins, listBundles: async () => bundles }
              : undefined,
        } as unknown as HostContext,
        notifier: { notify } as unknown as Notifier,
        logger,
        once: false,
        settleMs: 0,
        updateWaitMs: 50,
        marketWaitMs: 500,
        browserEnabled: () => true,
        hasPage: () => true,
      })
      reporter.start()
      await vi.advanceTimersByTimeAsync(100)
      expect(notify).not.toHaveBeenCalled()
      reporter.reportUpdatable(3)
      await vi.advanceTimersByTimeAsync(0)
      expect(notify).toHaveBeenCalledTimes(1)
      expect((notify.mock.calls[0]?.[0] as NotificationIntent | undefined)?.body).toContain(
        '3个插件可升级',
      )
      reporter.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
