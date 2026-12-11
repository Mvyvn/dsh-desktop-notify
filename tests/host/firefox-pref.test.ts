// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFirefoxPrefManager, FIREFOX_NOTIFICATION_PREF } from '../../src/host/firefox-pref.ts'

const roots: string[] = []

async function fixture(
  prefsValue: boolean,
): Promise<{ root: string; user: string; profile: string }> {
  const root = await mkdtemp(join(tmpdir(), 'ddn-firefox-'))
  roots.push(root)
  const profile = join(root, 'Profiles', 'p1')
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(root, 'profiles.ini'),
    '[General]\nVersion=2\n\n[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/p1\nDefault=1\n',
  )
  await writeFile(
    join(profile, 'prefs.js'),
    `user_pref("${FIREFOX_NOTIFICATION_PREF}", ${prefsValue ? 'true' : 'false'});\n`,
  )
  const user = join(profile, 'user.js')
  await writeFile(user, 'user_pref("browser.example", true);\n')
  return { root, user, profile }
}

function manager(root: string, platform: NodeJS.Platform = 'win32') {
  return createFirefoxPrefManager({ root, platform })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Firefox preference manager', () => {
  it('reports the default profile and its current value', async () => {
    const { root } = await fixture(false)
    const status = manager(root).status()
    expect(status).toEqual({
      available: true,
      writable: true,
      local: true,
      profile: 'default',
      configured: true,
      managed: false,
      value: false,
      reason: null,
    })
  })

  it('sets and reverts a managed block without touching other preferences', async () => {
    const { root, user } = await fixture(true)
    const pref = manager(root)
    expect(pref.status().configured).toBe(false)

    const set = pref.apply('set')
    expect(set.snapshot).toMatchObject({
      configured: true,
      managed: true,
      writable: true,
      reason: null,
      value: false,
    })
    expect(set.profilePath).toContain('Profiles')
    const afterSet = await readFile(user, 'utf8')
    expect(afterSet).toContain('browser.example')
    expect(afterSet).toContain('dsh-desktop-notify firefox pref')

    const revert = pref.apply('revert')
    expect(revert.snapshot).toMatchObject({
      configured: false,
      managed: true,
      writable: true,
      value: true,
    })
    const afterRevert = await readFile(user, 'utf8')
    expect(afterRevert).toContain('browser.example')
    expect(afterRevert).toContain('dsh-desktop-notify firefox pref')
    expect(afterRevert).toContain(`${FIREFOX_NOTIFICATION_PREF}", true`)
    expect(afterRevert).not.toContain(`${FIREFOX_NOTIFICATION_PREF}", false`)
  })

  it('reverts a stale false in prefs.js instead of leaving it configured', async () => {
    const { root, profile } = await fixture(true)
    const pref = manager(root)
    pref.apply('set')
    pref.apply('revert')
    // Firefox may persist the previous false into prefs.js after a restart.
    await writeFile(
      join(profile, 'prefs.js'),
      `user_pref("${FIREFOX_NOTIFICATION_PREF}", false);\n`,
    )
    expect(pref.status()).toMatchObject({
      configured: false,
      managed: true,
      value: true,
    })
  })

  it('creates user.js when the profile has none', async () => {
    const { root, user } = await fixture(true)
    await rm(user)
    const result = manager(root).apply('set')
    expect(result.error).toBeUndefined()
    const text = await readFile(user, 'utf8')
    expect(text).toContain(`${FIREFOX_NOTIFICATION_PREF}", false`)
  })

  it('accepts a profile that has no prefs.js yet', async () => {
    const { root, profile } = await fixture(true)
    await rm(join(profile, 'prefs.js'))
    expect(manager(root).status()).toMatchObject({
      available: true,
      writable: true,
      reason: null,
    })
  })

  it('honors a user preference that appears after the managed block', async () => {
    const { root, user } = await fixture(true)
    const pref = manager(root)
    pref.apply('set')
    const text = await readFile(user, 'utf8')
    await writeFile(user, `${text}\nuser_pref("${FIREFOX_NOTIFICATION_PREF}", true);\n`)
    expect(pref.status()).toMatchObject({
      configured: false,
      managed: true,
      value: true,
    })
  })

  it('removes a later assignment when writing so its own line stays effective', async () => {
    const { root, user } = await fixture(true)
    const pref = manager(root)
    pref.apply('set')
    const text = await readFile(user, 'utf8')
    await writeFile(user, `${text}\nuser_pref("${FIREFOX_NOTIFICATION_PREF}", true);\n`)
    expect(pref.status().configured).toBe(false)
    expect(pref.apply('set').error).toBeUndefined()
    const after = await readFile(user, 'utf8')
    expect(after.split(`user_pref("${FIREFOX_NOTIFICATION_PREF}"`)).toHaveLength(2)
    expect(pref.status()).toMatchObject({ configured: true, managed: true, value: false })
  })

  it('refuses to overwrite a user.js it cannot read safely', async () => {
    const { root, user } = await fixture(true)
    const big = `//${'x'.repeat(1024 * 1024)}`
    await writeFile(user, big)
    const result = manager(root).apply('set')
    expect(result.error).toBe('user-js-too-large')
    expect(await readFile(user, 'utf8')).toBe(big)
  })

  it('reads a symlinked user.js but refuses to write through it', async () => {
    const { root, user } = await fixture(true)
    const target = join(root, 'shared-user.js')
    const original = `user_pref("${FIREFOX_NOTIFICATION_PREF}", false);\n`
    await writeFile(target, original)
    await rm(user)
    try {
      await symlink(target, user, 'file')
    } catch {
      // Windows without symlink privilege cannot exercise this branch.
      return
    }
    const pref = manager(root)
    expect(pref.status()).toMatchObject({
      available: true,
      writable: false,
      reason: 'user-js-symlink',
      configured: true,
      managed: false,
      value: false,
    })
    const result = pref.apply('set')
    expect(result.error).toBe('user-js-symlink')
    expect(result.profilePath).toBeNull()
    expect(await readFile(target, 'utf8')).toBe(original)
  })

  it('does not write when the browser is on another device', async () => {
    const { root, user } = await fixture(true)
    const before = await readFile(user, 'utf8')
    const result = manager(root).apply('set', { local: false })
    expect(result.profilePath).toBeNull()
    expect(result.snapshot).toMatchObject({
      available: true,
      writable: false,
      local: false,
      reason: 'remote',
    })
    expect(await readFile(user, 'utf8')).toBe(before)
  })

  it('reports the Windows-only preference on another host platform', async () => {
    const { root } = await fixture(true)
    expect(manager(root, 'linux').status()).toMatchObject({
      available: false,
      writable: false,
      reason: 'not-windows',
    })
  })

  it('does not expose a profile whose path escapes the Firefox root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ddn-firefox-'))
    roots.push(root)
    await writeFile(
      join(root, 'profiles.ini'),
      '[Profile0]\nName=evil\nIsRelative=1\nPath=../../outside\nDefault=1\n',
    )
    expect(manager(root).status().available).toBe(false)
  })

  it('does not follow a profile directory linked outside the Firefox root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ddn-firefox-'))
    roots.push(root)
    const outside = await mkdtemp(join(tmpdir(), 'ddn-firefox-outside-'))
    roots.push(outside)
    const outsideUser = join(outside, 'user.js')
    const original = 'user_pref("browser.outside", true);\n'
    await writeFile(outsideUser, original)
    await mkdir(join(root, 'Profiles'), { recursive: true })
    try {
      await symlink(
        outside,
        join(root, 'Profiles', 'linked'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )
    } catch {
      // A platform without directory links cannot exercise this branch.
      return
    }
    await writeFile(
      join(root, 'profiles.ini'),
      '[Profile0]\nName=linked\nIsRelative=1\nPath=Profiles/linked\nDefault=1\n',
    )
    const pref = manager(root)
    expect(pref.status().available).toBe(false)
    const result = pref.apply('set')
    expect(result.profilePath).toBeNull()
    expect(await readFile(outsideUser, 'utf8')).toBe(original)
  })

  it('reports unavailable when no Firefox root exists', () => {
    expect(manager(join(tmpdir(), 'ddn-missing-firefox-root')).status()).toEqual({
      available: false,
      writable: false,
      local: true,
      profile: null,
      configured: false,
      managed: false,
      value: null,
      reason: 'no-profile',
    })
  })
})
