// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Host entry point. The Loader imports this file as the package main; the
 * whole plugin body lives under `host/` so this module stays a stable export
 * list.
 */

export { apply, Config, inject, name } from './host/plugin.ts'
export {
  NOTIFY_API_CAPABILITIES,
  NOTIFY_API_VERSION,
  type NotifyApi,
  type NotifyApiItem,
  type NotifyApiOutcome,
  type NotifyApiReason,
  type NotifyClick,
  type NotifySessionRef,
  type NotifyUrgency,
} from './shared/api.ts'
