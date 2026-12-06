// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFirefoxPrefManager, FIREFOX_NOTIFICATION_PREF } from '../../src/host/firefox-pref.ts'

const roots: string[] = []

async function fixture(prefsValue: boolean): Promise<{ root: string; user: string }> {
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
  return { root, user }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Firefox preference manager', () => {
  it('reports the default profile and its current value', async () => {
    const { root } = await fixture(false)
    const status = createFirefoxPrefManager({ root }).status()
    expect(status).toEqual({
      available: true,
      profile: 'default',
      configured: true,
      managed: false,
      value: false,
    })
  })

  it('sets and reverts a managed block without touching other preferences', async () => {
    const { root, user } = await fixture(true)
    const manager = createFirefoxPrefManager({ root })
    expect(manager.status().configured).toBe(false)

    const set = manager.apply('set')
    expect(set.snapshot).toMatchObject({ configured: true, managed: true, value: false })
    expect(set.profilePath).toContain('Profiles')
    const afterSet = await readFile(user, 'utf8')
    expect(afterSet).toContain('browser.example')
    expect(afterSet).toContain('dsh-desktop-notify firefox pref')

    const revert = manager.apply('revert')
    expect(revert.snapshot).toMatchObject({ configured: false, managed: true, value: true })
    const afterRevert = await readFile(user, 'utf8')
    expect(afterRevert).toContain('browser.example')
    expect(afterRevert).toContain(`${FIREFOX_NOTIFICATION_PREF}", true`)
  })

  it('refuses to overwrite a user.js it cannot read safely', async () => {
    const { root, user } = await fixture(true)
    const big = `//${'x'.repeat(1024 * 1024)}`
    await writeFile(user, big)
    const result = createFirefoxPrefManager({ root }).apply('set')
    expect(result.error).toBe('user-js-too-large')
    expect(await readFile(user, 'utf8')).toBe(big)
  })

  it('does not expose a profile whose path escapes the Firefox root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ddn-firefox-'))
    roots.push(root)
    await writeFile(
      join(root, 'profiles.ini'),
      '[Profile0]\nName=evil\nIsRelative=1\nPath=../../outside\nDefault=1\n',
    )
    expect(createFirefoxPrefManager({ root }).status().available).toBe(false)
  })

  it('reports unavailable when no Firefox root exists', () => {
    expect(
      createFirefoxPrefManager({ root: join(tmpdir(), 'ddn-missing-firefox-root') }).status(),
    ).toEqual({
      available: false,
      profile: null,
      configured: false,
      managed: false,
      value: null,
    })
  })
})
