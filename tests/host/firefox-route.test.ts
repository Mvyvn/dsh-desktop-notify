// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFirefoxPrefManager } from '../../src/host/firefox-pref.ts'
import { createRateLimiter } from '../../src/host/rate-limit.ts'
import { createFirefoxPrefHandler } from '../../src/host/routes/firefox-pref.ts'
import { FakeResponse, fakeRequest } from './fake-http.ts'

const roots: string[] = []

async function fixture(): Promise<{ root: string; user: string }> {
  const root = await mkdtemp(join(tmpdir(), 'ddn-firefox-route-'))
  roots.push(root)
  const profile = join(root, 'Profiles', 'p1')
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(root, 'profiles.ini'),
    '[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/p1\nDefault=1\n',
  )
  const user = join(profile, 'user.js')
  await writeFile(user, 'user_pref("browser.example", true);\n')
  return { root, user }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function owner(): { id: string; principal: { kind: string } } {
  return { id: 'peer-1', principal: { kind: 'owner' } }
}

describe('Firefox preference route', () => {
  it('returns a local snapshot with writable state', async () => {
    const { root } = await fixture()
    const handler = createFirefoxPrefHandler({
      manager: createFirefoxPrefManager({ root, platform: 'win32' }),
      origin: () => 'http://127.0.0.1:3080',
    })
    const res = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', restart: false }),
      }),
      res.asResponse(),
      owner(),
    )
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toMatchObject({
      available: true,
      writable: true,
      local: true,
      reason: null,
    })
  })

  it('refuses to write for a non-loopback browser', async () => {
    const { root, user } = await fixture()
    const before = await readFile(user, 'utf8')
    const handler = createFirefoxPrefHandler({
      manager: createFirefoxPrefManager({ root, platform: 'win32' }),
      origin: () => 'http://127.0.0.1:3080',
    })
    const res = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        remoteAddress: '10.0.0.5',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'set', restart: false }),
      }),
      res.asResponse(),
      owner(),
    )
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toMatchObject({
      writable: false,
      local: false,
      reason: 'remote',
    })
    expect(await readFile(user, 'utf8')).toBe(before)
  })

  it('treats a forwarded request as remote even over a loopback proxy', async () => {
    const { root } = await fixture()
    const handler = createFirefoxPrefHandler({
      manager: createFirefoxPrefManager({ root, platform: 'win32' }),
      origin: () => 'http://127.0.0.1:3080',
    })
    const res = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.7',
        },
        body: JSON.stringify({ action: 'status' }),
      }),
      res.asResponse(),
      owner(),
    )
    expect(JSON.parse(res.body)).toMatchObject({ local: false, reason: 'remote' })
  })

  it('requires an owner peer and a bounded JSON body', async () => {
    const { root } = await fixture()
    const handler = createFirefoxPrefHandler({
      manager: createFirefoxPrefManager({ root, platform: 'win32' }),
      origin: () => 'http://127.0.0.1:3080',
    })
    const denied = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
      denied.asResponse(),
      { id: 'peer-2', principal: { kind: 'user' } },
    )
    expect(denied.statusCode).toBe(403)

    const oversized = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', padding: 'x'.repeat(5000) }),
      }),
      oversized.asResponse(),
      owner(),
    )
    expect(oversized.statusCode).toBe(400)
  })

  it('rate-limits repeated requests', async () => {
    const { root } = await fixture()
    const handler = createFirefoxPrefHandler({
      manager: createFirefoxPrefManager({ root, platform: 'win32' }),
      origin: () => 'http://127.0.0.1:3080',
      limiter: createRateLimiter({ windowMs: 60_000, limit: 1 }),
      now: () => 1_767_225_600_000,
    })
    const first = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status' }),
      }),
      first.asResponse(),
      owner(),
    )
    expect(first.statusCode).toBe(200)
    const second = new FakeResponse()
    await handler(
      fakeRequest({
        url: '/dnotify/firefox-pref',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status' }),
      }),
      second.asResponse(),
      owner(),
    )
    expect(second.statusCode).toBe(429)
  })
})
