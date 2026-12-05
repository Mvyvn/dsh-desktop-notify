#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Bundle the browser half of the plugin.
 *
 * The shell loads `exports["./client"]` because package.json declares
 * `dsh.client`, so the bundle is one classic script that registers a
 * `window.__ModuleLoader__` factory. The service worker is a separate classic
 * script served by the host at `/dnotify/sw.js`; it is never registered on the
 * desktop runtime (`dsh-app:` does not allow service workers).
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const TARGETS = [
  { entry: 'src/client/register.ts', outfile: 'lib/client.js', name: 'client' },
  { entry: 'src/client/service-worker.ts', outfile: 'lib/sw.js', name: 'service worker' },
]

const present = TARGETS.filter((target) => existsSync(target.entry))
if (present.length === 0) {
  console.log('SKIP client build: no client entry points yet')
  process.exit(0)
}

const manifest = JSON.parse(await readFile('package.json', 'utf8'))
if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
  throw new Error('package.json: "name" is required to register the client bundle')
}

for (const target of present) {
  await build({
    entryPoints: [target.entry],
    outfile: target.outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome120', 'firefox120'],
    sourcemap: false,
    minify: false,
    legalComments: 'none',
    define: { __DDN_CLIENT_ID__: JSON.stringify(manifest.name) },
    logLevel: 'warning',
  })
  console.log(`built ${target.outfile} (${target.name})`)
}
