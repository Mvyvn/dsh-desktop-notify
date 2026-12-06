// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The Cordis entry named by package.json.
 *
 * The export surface stays this small on purpose: `name`, `inject`, and
 * `apply` are the whole contract the Loader needs. Everything else is built by
 * the composition root after the context is validated.
 */

import { PLUGIN_VERSION } from '../shared/version.ts'
import { compose } from './composition.ts'
import { parseConfig } from './config.ts'
import { asHostContext } from './dsh.ts'

/** Settings schema the Loader/plugin page reads. */
export { Config } from './config.ts'

/** Cordis function-plugin name. */
export const name = 'dsh-desktop-notify'

/** The only required host service. */
export const inject = ['webServer']

/**
 * Load the plugin.
 *
 * Configuration is validated before any service is built, so a typo fails the
 * load with the offending key instead of silently disabling a channel.
 */
export async function apply(rawCtx: unknown, rawConfig: unknown): Promise<void> {
  const ctx = asHostContext(rawCtx)
  const config = parseConfig(rawConfig)
  let composition: Awaited<ReturnType<typeof compose>> | undefined
  try {
    composition = await compose(ctx, config)
    const active = composition
    ctx.effect(() => {
      let withdraw: (() => void) | undefined
      if (typeof ctx.provide === 'function') {
        try {
          const dispose = ctx.provide('desktopNotify', active.api)
          if (typeof dispose === 'function') withdraw = dispose
          else ctx.logger.warn({}, 'api.service-no-disposer')
        } catch (error) {
          ctx.logger.warn(
            { error: error instanceof Error ? error.name : 'unknown' },
            'api.service-registration-failed',
          )
        }
      } else {
        ctx.logger.warn({}, 'api.service-unavailable')
      }
      return async () => {
        try {
          withdraw?.()
        } finally {
          await active.dispose()
        }
      }
    }, 'dsh-desktop-notify: composition')
    ctx.logger.info(
      {
        version: PLUGIN_VERSION,
        browser: config.browser,
        silence: config.silence,
        native: config.native,
      },
      'plugin.started',
    )
    const check = await active.selfCheckReady()
    ctx.logger.info(
      { ok: check.ok, failed: check.checks.filter((item) => !item.ok).map((item) => item.name) },
      'selfcheck.result',
    )
    if (!check.ok) {
      ctx.logger.warn(
        { failed: check.checks.filter((item) => !item.ok).map((item) => item.name) },
        'selfcheck.failed',
      )
    }
  } catch (error) {
    await composition?.dispose().catch(() => undefined)
    ctx.logger.error(
      { version: PLUGIN_VERSION, error: error instanceof Error ? error.name : 'unknown' },
      'plugin.start-failed',
    )
    throw error
  }
}
