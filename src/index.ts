// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * DSH 宿主在加载插件时传入的上下文子集。
 * 完整宿主类型由 DSH 提供；这里只声明当前入口真正使用的成员。
 */
export interface HostContext {
  readonly logger: {
    info(message: string): void
  }
}

export const name = 'dsh-desktop-notify'

/**
 * v3 脚手架入口。当前只确认插件被宿主加载，
 * 通知链路按 docs/CONTRIBUTING.md 的分层在后续切片接入。
 */
export function apply(ctx: HostContext): void {
  ctx.logger.info('[dsh-desktop-notify] v3 scaffold loaded')
}
