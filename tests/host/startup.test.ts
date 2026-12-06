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
})
