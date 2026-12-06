// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { describe, expect, it, vi } from 'vitest'
import { createActivator } from '../../src/host/activator.ts'
import type { LoggerLike } from '../../src/host/dsh.ts'
import { EntryUrlCapture } from '../../src/host/entry-url.ts'
import type { Launcher } from '../../src/host/launcher.ts'
import { PageRegistry } from '../../src/host/page-registry.ts'
import type { SseHub } from '../../src/host/sse-channel.ts'
import type { ClickEntry, NavigateCommand, Runtime } from '../../src/shared/contract.ts'
import { type ClickId, makePageId } from '../../src/shared/ids.ts'

const NOW = 1_767_225_600_000
const ORIGIN = 'http://127.0.0.1:3080'
const pageId = makePageId(() => 0xab / 256)

const logger: LoggerLike = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function setup(runtime: Runtime = 'web') {
  let current: Runtime = runtime
  const registry = new PageRegistry({ now: () => NOW })
  const commands: NavigateCommand[] = []
  const hub = {
    sendNavigate: vi.fn((_: string, command: NavigateCommand) => {
      commands.push(command)
      return true
    }),
  } as unknown as SseHub
  const launcher = { open: vi.fn(async () => ({ ok: true as const })) } as unknown as Launcher & {
    open: ReturnType<typeof vi.fn>
  }
  const entry = new EntryUrlCapture(() => ORIGIN)
  const activator = createActivator({
    registry,
    hub,
    entry,
    launcher,
    now: () => NOW,
    log: logger,
    runtime: () => current,
    makeClickId: () => 'c_0123456789abcdef' as ClickId,
  })
  return {
    registry,
    hub,
    launcher,
    commands,
    activator,
    setRuntime: (next: Runtime) => {
      current = next
    },
  }
}

function attachPage(registry: PageRegistry, runtime: Runtime = 'web', stale = false): void {
  registry.attach(pageId)
  registry.report(pageId, {
    seq: 1,
    focused: true,
    visibility: 'visible',
    sessionId: 'session-a',
    path: '/',
    runtime,
  })
  if (stale) {
    // A page whose last report is older than the idle window is unusable.
    const store = (registry as unknown as { pages: Map<string, { lastSeenMs: number }> }).pages
    const page = store.get(pageId)
    if (page !== undefined) page.lastSeenMs = NOW - 11 * 60 * 1000
  }
}

const session = { kind: 'session', sessionId: 'session-a' } as const
const entry: ClickEntry = 'protocol'

describe('createActivator', () => {
  it('ignores a none target without launching anything', async () => {
    const test = setup()
    const outcome = await test.activator.activate({ kind: 'none' }, entry)
    expect(outcome.kind).toBe('ignored')
    expect(test.launcher.open).not.toHaveBeenCalled()
  })

  it('opens the authenticated deep link when no page is attached', async () => {
    const test = setup()
    const outcome = await test.activator.activate(session, entry)
    expect(outcome.kind).toBe('opened')
    if (outcome.kind === 'opened') {
      expect(outcome.url).toBe(`${ORIGIN}/#dsh-notify=session%3Asession-a`)
    }
    expect(test.launcher.open).toHaveBeenCalledTimes(1)
  })

  it('delivers to the attached page and never opens a window', async () => {
    const test = setup()
    attachPage(test.registry)
    const outcome = await test.activator.activate(session, entry)
    expect(outcome).toMatchObject({ kind: 'delivered', pageId, focused: false })
    expect(test.launcher.open).not.toHaveBeenCalled()
    expect(test.commands[0]).toMatchObject({ clickId: 'c_0123456789abcdef', target: session })
  })

  it('opens an external url target even when a page is attached', async () => {
    const test = setup()
    attachPage(test.registry)
    const outcome = await test.activator.activate(
      { kind: 'url', url: 'https://example.com/' },
      entry,
    )
    expect(outcome.kind).toBe('opened')
    expect(test.launcher.open).toHaveBeenCalledWith('https://example.com/')
    expect(test.hub.sendNavigate).not.toHaveBeenCalled()
  })

  it('raises the desktop shell before delivering', async () => {
    const test = setup('desktop')
    attachPage(test.registry, 'desktop')
    const outcome = await test.activator.activate(session, entry)
    expect(outcome).toMatchObject({ kind: 'delivered', focused: true })
    expect(test.launcher.open).toHaveBeenCalledWith('dsh://open')
    expect(test.hub.sendNavigate).toHaveBeenCalledTimes(1)
  })

  it('raises the window only when the desktop has no page to deliver to', async () => {
    const test = setup('desktop')
    const outcome = await test.activator.activate(session, entry)
    expect(outcome.kind).toBe('focused')
    expect(test.launcher.open).toHaveBeenCalledTimes(1)
    expect(test.launcher.open).toHaveBeenCalledWith('dsh://open')
    expect(test.hub.sendNavigate).not.toHaveBeenCalled()
  })

  it('reports not-ready instead of falling back when the page disappeared', async () => {
    const test = setup()
    attachPage(test.registry)
    ;(test.hub.sendNavigate as unknown as ReturnType<typeof vi.fn>).mockReturnValue(false)
    const outcome = await test.activator.activate(session, entry)
    expect(outcome).toEqual({ kind: 'failed', clickId: 'c_0123456789abcdef', reason: 'not-ready' })
    expect(test.launcher.open).not.toHaveBeenCalled()
  })

  it('delivers to a stale page while its stream is still attached', async () => {
    const test = setup()
    attachPage(test.registry, 'web', true)
    const outcome = await test.activator.activate(session, entry)
    expect(outcome.kind).toBe('delivered')
    expect(test.hub.sendNavigate).toHaveBeenCalledTimes(1)
    expect(test.launcher.open).not.toHaveBeenCalled()
  })
})
