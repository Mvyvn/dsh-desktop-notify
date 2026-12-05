// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Build-time plugin id. `scripts/build-client.mjs` replaces it with the
 * package name from package.json; the client module loader requires the
 * registered id to match the installed package name exactly.
 */
declare const __DDN_CLIENT_ID__: string

/**
 * The web shell's client-module registration sink. A bundle registers its
 * factory once, after the shell has installed the sink and before the loader
 * materializes the package.
 */
interface DdnModuleLoader {
  load(registration: {
    readonly id: string
    readonly factory: (require: (specifier: string) => unknown) => unknown
  }): void
}

interface Window {
  readonly __ModuleLoader__?: DdnModuleLoader
}
