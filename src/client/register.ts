// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Client bundle registration.
 *
 * The shell loads `exports["./client"]` as one classic script and expects it to
 * call `window.__ModuleLoader__.load` exactly once with the installed package
 * name. The id is injected by `scripts/build-client.mjs` from package.json so
 * the two cannot drift.
 */

import { apply } from './index.ts'

const loader = window.__ModuleLoader__
if (loader === undefined) {
  throw new Error('dsh-desktop-notify: window.__ModuleLoader__ is missing')
}

loader.load({
  id: __DDN_CLIENT_ID__,
  factory: (require) => ({
    inject: ['slots', 'configForms'],
    apply: (ctx: unknown) => apply(ctx, { react: require('react') }),
  }),
})
