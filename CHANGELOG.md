# Changelog

All notable changes to this project are documented in this file.

The format is based on Keep a Changelog, and this project adheres to Semantic Versioning.

## [Unreleased]

## [3.0.0-rc.5] - 2026-12-09

### Changed

- Background-job notifications (`job-settled`) now start disabled, with the "any DSH page focused" silence mode; every other kind still starts enabled with session silence.
- The package name is now `@yunaxis/dsh-desktop-notify`. `@mvyvn/dsh-desktop-notify` was never published to npm; an installed copy under the old name has to be removed before installing the new one, because two plugins that both provide `desktopNotify` cannot run in one profile.

### Fixed

- Repository links in `package.json`, the README, `COPYRIGHT`, the security report URL and the problem-type base still named the previous account; they now point at `YunAxis/dsh-desktop-notify`.
- The release workflow published notes but attached no installable artifact, so an entry that cannot rely on a build-time install had nothing to point at. The workflow now packs with `npm pack --ignore-scripts`, reusing the build `verify` approved instead of rebuilding it, checks that the tarball carries `lib/index.js` and `lib/client.js`, and attaches `dsh-desktop-notify-<version>.tgz` to the tag's release; `*.tgz` is ignored so a local `npm pack` never lands in a commit.
- A click token consumed before a restart could be replayed after it: reservations lived in memory only, and the 4096-entry bound evicted still-valid ones. Reservations are now journaled to `consumed.jsonl` next to the signing key and replayed on start, and a full or unreadable journal fails closed with 503 `token-store-unavailable` instead of dropping a valid reservation.
- A first presence report that was only a liveness beat opened the silence window, and a placeholder page created by an SSE attach started with attention already set. `attentionMs` now starts as `null` and only a real report sets it; a beat-only page stays alive but is not treated as attended.
- A native click that found no captured DSH entry URL redirected the OS-opened tab to the bare origin; a browser without a session cookie then landed on the host's `unauthorized` page. A deep link now asks the host to collect entry URLs again when none was captured (a plugin reload, for example), and keeps the bare-origin fallback only when no provider answers.
- The startup brief waited two seconds for the first page, so a page reconnecting after a host restart could miss the browser lane and the brief fell back to a native notification. The page wait is now five seconds.

## [3.0.0-rc.4] - 2026-12-08

### Changed

- A page that has been idle for longer than the delivery window no longer loses the browser channel: the host writes a keepalive comment on the SSE stream (every 25 s) and the page answers with a presence beat at most once a minute, so presence stays inside `pageIdleMs` without a timer of its own. The beat only refreshes liveness; silence is still decided by the last user event (`attentionMs`), which a beat never moves.
- Reading a long answer keeps the silence window open. `keydown`, `pointerdown`, `wheel` and `scroll` only set a flag, and the next keepalive answer reports it as a user event instead of a beat — no extra request, no timer, and `pointermove` is deliberately not listened to.
- A page that held a delivery stream and lost it is asked to rebuild on its next presence report (`{ stream: 'reconnect' }`), so a long host restart no longer needs a tab switch or a manual reload.

### Fixed

- An idle page fell back to the native channel after ten minutes without a DOM event: presence aged out of the delivery window and every notification switched to Windows Toast / Linux D-Bus while the tab was still open and looked healthy. `tests/client/idle-lane.test.ts` drives the real chain at the host's keepalive cadence.
- A native Toast click that found an attached page parked the OS-opened browser tab on a static explanation page. The tab is now redirected to the authenticated deep link after the SSE `navigate`, so the click lands in DSH instead of a dead end; the token never appears in the redirect.
- The native delivery log now carries the lane reason (`no-page`, `page-idle`, `permission`, `browser-ready`, `browser-disabled`, `desktop-no-page`), so a silent channel switch is diagnosable without debug logging.
- A page whose SSE stream died after the client's three single-shot retries stayed without delivery until the tab was switched or reloaded; the next presence report now asks for a rebuild. Only a page that actually held a stream is asked, so the initial attach is never mistaken for a dead connection.
- Desktop delivery no longer writes into a window that stopped reporting: an attached page also has to be inside the presence window, and a frozen Electron window falls back to the native entrance instead of losing the notification.
- `POST /dnotify/pages/report` accepts the optional `beat` flag; a report without it still counts as attention, so an older page bundle keeps its silence behaviour.

## [3.0.0-rc.3] - 2026-12-08

### Changed

- OS entrance tokens are single-use: `/click`, `/activate` and the native activation callback share one `jti` reservation, and a replay returns 409 `token-reused`. A click that reached nothing returns its reservation so a retry still works.
- Windows toast shows run through a bounded pool (3 concurrent, 8 queued, 5 s wait). An overloaded show reports `toast-overloaded`, and a failed registry registration is not retried for 30 s.
- Deep links that arrive before `uiWorkspace` exists share one parked waiter: the newest target replaces the older, the wait expires after 15 s, and disposal removes the listener.
- `powershell.exe` and `reg.exe` are addressed by their `%SystemRoot%` paths instead of `PATH`.
- The public `desktopNotify` limits (160/400 code points) and the internal protocol limits (200/500) are documented as separate layers; neither applies to the other.

### Fixed

- A web deep link is based on the captured root-token URL only after the host answers that exchange below 400, and only when the request carried no existing DSH session cookie. Several exchanges may be in flight, so a rejected request cannot hide the accepted one. A forged `?token=` can no longer replace the authenticated entry URL.
- The token key file is rejected when `lstat` reports a symlink or the descriptor names a different file; a multiply linked file, a foreign owner or an over-permissive mode is repaired or replaced instead of trusted.
- A click whose activation throws returns its token reservation, so a path that produced no effect does not burn the notification.
- A Firefox profile directory linked outside the Firefox root is no longer a write target, and the restart helper closes only windows owned by a running `firefox.exe`.
- A huge or sparse `sessionId` array stops being walked once the visit budget is spent instead of iterating every element.
- The SSE keepalive is skipped while the socket is under backpressure, so a blocked page cannot have a delivery evicted by a ping.
- The plugin page no longer keeps a successful switch write as a permanent override: once the host value moves — this tab's write landing or another tab editing the same field — the form shows the host value again.

## [3.0.0-rc.2] - 2026-12-08

### Added

- `❓ DSH 等待你的回答`: the `user-questions/request` waterfall and `tool/ptc-dispatch` sub-calls announce a prompt. A five-second key scoped by session and text keeps one prompt from announcing twice.
- `🚫 DSH 操作被自动拒绝`: a rejection within 500 ms of its ask is reported as an automatic denial; a human rejection in the panel is not echoed back.
- Native notifications render the official DeepSeek whale in brand blue `#4D6BFE` (`assets/deepseek-whale.png`) and request the platform's system notification sound. Browser notifications no longer force `silent`, so the browser lane keeps the system chime.
- Linux sends the `sound-name` hint and supports non-empty D-Bus hint dictionaries.
- `perf-budget.json` with a `check:budget` step in `npm run verify`: the client bundle is gated at 40 KiB gzip and the service worker at 8 KiB, measured after the build.

### Changed

- The notifier resolves an intent once; `notify()` and `enqueue()` no longer carry two copies of the lane decision and differ only in the native terminal step.
- The startup reporter waits without polling: a page attach and a market report are events, and each deadline is one cancellable timer.
- A normal shutdown clears this plugin's own notifications: Windows removes the app's toast history (`ToastNotificationManager.History.Clear`; skipped when this process showed none), and a page that receives the stream's `bye: shutdown` closes its page and service-worker notifications. A crashed host and Linux notification history stay outside the plugin's control.

- Startup brief timing: the loader settle wait is 2 s (was 10 s) and one 2 s deadline covers both the market report and the first page. A report that arrives before the inventory settles is used immediately, a reconnect after load re-reads the market count, and a desktop host waits for the market like a browser host.
- `⛔ DSH 会话终止` uses a fixed reason vocabulary: `错误（原因）`, `异常中断（原因）`, `异常中断（服务重启）`, `异常中断（分叉时回合未结束）`, `未知错误（原因类型）`; token limits, blocking and aborts keep their own text.
- The per-kind rows read 审批请求 / 等待回答 / 操作被拒绝. v2 `ask` rows now migrate to `question` instead of `approval-asked`, and `denied` rows migrate to `denied`, so an upgraded profile disables the category it actually turned off.
- Approval and denial bodies use `[tool]reason` without the full-width parentheses that wrapped the reason.
- The startup market check starts as early as the page allows (one retry for a route that mounts late). With a page attached, the brief waits for that check (up to 8 s) instead of racing it; a failed check reports `null` so the brief is not delayed, and still only one brief is sent.

### Fixed

- A forked session is no longer reported through its parent: only `header.origin === 'subagent'` climbs `header.parentSession`, so a fork keeps its own title, workspace and deep link.
- The startup report runs once per page load: the load-time call and the first stream hello share one market read, and only a later reconnect reads the market again.
- The market read spends one 7 s budget across both attempts, so a retry cannot outlive the host's 8 s window for the count.
- A session event that does not notify no longer reads the session title service, which folds the event log; session facts are read only for event types that become a notification.
- The Windows toast backend resolves the icon `file:` URI once per process instead of checking the file before every toast.
- The host-wide request listener stops at a held entry credential before building an absolute URL.

## [3.0.0-rc.1] - 2026-12-06

### Added

- Browser lane: page presence reporting, SSE delivery, page-level notifications that restore a minimized window on click, a service-worker fallback, deep-link fallback, and click acknowledgement.
- Per-kind notification settings on the plugin page: one switch and one silence policy per event kind. v2 `types` rows are migrated onto the v3 kinds that survived (`task`→`turn-end`, `jobs`→`job-settled`, and so on), so an upgraded profile keeps the categories the user had disabled.
- Notification-permission configuration on the plugin page: browser/native/debug switches, live volatile values, and a permission-listening modal with granted/default/denied/unsupported states. The plugin page's own switch is the master control; `enabled` remains accepted but hidden.
- Event emoji in notification titles (`🚀`, `✅`, `🖥️`, `⏳`, `🧰`, `🕒`, `🗜️`, `🤖`, `🎯`, `⏰`).
- Startup brief: one `🚀 DSH 插件启动简报` per process, counting only user-installed bundle rows (loaded / abnormal / disabled). When `dshmarket` is installed and enabled, the page reads its same-origin update summary and appends the upgradable count; clicking opens the sidebar Plugins page.
- Persistent-terminal notifications: `terminal_open` / `terminal_close` tool events produce separate `🖥️ DSH 持久终端已启动` / `已终止` notifications instead of being mixed into background-job notifications.
- Firefox compatibility row: only Firefox on Windows shows the managed preference and can set/revert `alerts.useSystemBackend.windows.notificationserver.enabled` by editing a marked block in `user.js`. On Windows the host enumerates every visible Firefox window, posts `WM_CLOSE`, waits for the owning processes to exit, and relaunches the same profile with `-new-tab` for the current DSH page (the `token` query parameter is removed); a refused close or a still-running process is reported instead of being force-killed. A browser on another host is reported as remote and never edits the host profile or restarts the host Firefox. Linux Firefox does not read this Windows-only preference or run the extra compatibility gate. The host route is owner-only and accepts no client-supplied path.
- Browser notification gating: when the page permission is not `granted`, or a Firefox-on-Windows page still needs the compatibility preference, the browser switch is forced off and disabled, the main status reads “权限不足，禁用浏览器通知”, and presence reports `browserReady: false` so the host chooses the native lane. Granting permission or finishing the Firefox setup restores the switch without a manual toggle.
- Self-contained plugin-page styles: a scoped stylesheet with DSH theme tokens, a keyboard-operable listbox, hover/active/focus-visible/disabled states, and a `prefers-reduced-motion` branch. It does not depend on dsh-claude-style.
- Native lane: Windows Toast with AUMID/protocol registration and PowerShell forwarder; Linux notification over a minimal D-Bus client with `ActionInvoked` handling.
- Activation: HMAC capability tokens, token-gated `/click` and `/activate`, one-shot deep links for closed pages, and desktop window raise before SSE delivery.
- Host ingress: explicit per-route authentication, page registry with sequence and capacity bounds, rate limits, and an RFC 9457 problem body.
- Observability: owner-only `/status`, startup self-check, redacted logging boundary, and a rotating click ledger.
- Tooling: TypeScript 7.1-rc, Biome, vitest, fast-check, esbuild client bundle, and a dependency-direction guard.
- Public API: a `desktopNotify` Cordis service for other plugins with `push`, `pushAlways`, `notify`, v2 four-state click targets, capability probing, a live API switch, and synchronous `queued` results.
- Developer API documentation at `docs/API.md`: service lifecycle, typed payload, capability meanings, stable reason codes, click targets, v2 differences, and examples. README keeps only the entry point and a link.

### Changed

- Notification bodies follow v2's `workspace/session:detail` layout. The session title comes from DSH's `sessionTitle` service and the workspace from the session's working directory; when neither exists the body is the detail alone, never the literal word “会话”. Completed turns use the first paragraph of the last assistant output, and a trailing full-width or ASCII colon is omitted from the quoted body; abort reasons use v2's full-width parentheses (`被 hook 中止（原因）`, `出错（原因）`, `异常中断（原因）`); approvals use `[工具]（详情）`; blocked goals use `目标（阻塞原因）`.
- Event titles follow v2's table, including `🤖 DSH 后台子代理已完成` (not “结束”) and `🗜️ DSH 上下文已压缩` (the body remains “上下文已智能压缩”). Job, approval, team-task, goal, schedule and subagent notifications use the event's own label/reason/objective/title; subagent and job click targets resolve to the top-level session.
- Plugin settings use the plugin page's native switch as the master control; the flat settings section now exposes a browser-notification switch (falling back to the native lane when off), the native switch, debug logging, and one switch/silence row per kind. The old `enabled` field is accepted but hidden. The two cards are titled 全局通知配置 / 逐项通知配置, per-kind labels are 会话任务 / 后台任务 / 子代理, and the dual-lane status reads 双通知管线运行正常.
- The public API baseline is `1.2.0`: `click.page.plugins` and stable result reasons are available, while v2's `led.*` and `dialog.four-state` capabilities are not implemented. `settings-plugins` remains unavailable and `page:plugins` is the only public page target.
- A notification decides its lane once; a failed browser write is dropped instead of falling back to native, so one event cannot produce two notifications.
- A service-worker click no longer acknowledges the handoff as `navigated`. The page acknowledges the real `openSession` outcome; the worker only acks a failed handoff or the no-window path.
- The DSH runtime version is reported as `unknown` because 0.2.2 exposes no version service; the compatibility range is enforced by `engines.dsh` at load time.
- Plugin settings are volatile: a switch writes through the host configuration service and the running notifier reads the new value without a restart. The page no longer asks from an unrelated first click.
- Installation documents the GitHub source path. DSH plugin manager and dsh-market both install through pnpm and block dependency build scripts by default, so a GitHub-source install needs `allowBuilds` for this repository, or a prebuilt GitHub Release tarball.

### Fixed

- Windows native Toast clicks now open the loopback `/dnotify/click` landing page instead of a `dsh-notify:` custom scheme, which Windows 11 does not deliver from an unpackaged toast. A missing page becomes a new authenticated tab; an attached page receives the SSE navigation and the landing tab remains closable.
- The dark-theme switch knob uses the base color on the light brand track instead of white-on-white; disabled controls dim their labels and switches consistently.
- Plugin-page buttons, switches and the silence menu now animate with transform/opacity transitions; the old inline styles could not express hover or focus states.
- DSH Desktop now uses page-level notifications while a page is attached: the click stays in the `dsh-app://app` page and switches the session without opening a browser. The runtime is read from the host profile, so a Desktop instance without a page is no longer mistaken for web. A Windows Desktop Toast without a page uses `dsh://open` instead of the HTTP landing page.
- A click delivers to any page with a live SSE stream; permission, Firefox readiness and the ten-minute report window only gate browser notification display, not session navigation.
- Linux D-Bus resolves `XDG_RUNTIME_DIR/bus` and `/run/user/<uid>/bus` when `DBUS_SESSION_BUS_ADDRESS` is absent, reconnects on the next show after a bus drop, and accepts the localized action label.
- The external API returns `internal` instead of throwing, bounds session lists, keeps `settings-plugins` out of the public page targets, and leaves a `none` target without a native click action.
- External API results use stable reason codes (`silenced`, `duplicate`, `page-gone`, `unloaded`, and so on) instead of leaking notifier or backend text. A failed or silenced attempt no longer occupies the 1.5-second duplicate window, session ids beyond 16 are ignored, and a disposed plugin reports `unloaded` to holders of the old service.
- Firefox profile discovery reads `profiles.ini` / `installs.ini`, accepts a profile without `prefs.js`, creates a missing `user.js`, and ignores an over-long list of install defaults. `revert` writes `true` back into the managed block so a stale `false` in `prefs.js` is overridden; a user preference after the block wins. The route rejects a remote or forwarded browser, caps its body at 4 KiB, rate-limits writes, and strips the DSH entry token from `reopenUrl`. Restart passes profile and URL as a Node argument array and parses the helper trailer even when PowerShell exits non-zero.
- The authoritative `webserver/entry-url` capture replaces a provisional root-token request capture, and same-origin data routes accept the webserver's configured origin when a reverse proxy rewrites `Host`.
- Windows Toast accepts a loopback activation URL without an explicit port, so a DSH instance on the default HTTP port can still use the `/click` landing page.
- The build removes `lib/` before compiling, so stale modules from an older layout cannot be included in `npm pack`.
- v2 profile keys `apiEnabled`, `ledPort`, `ledBaud` and `ledAttention` are accepted; `apiEnabled` maps to the API switch.
- Firefox `user.js` is replaced atomically and is left untouched when it exceeds the read limit or cannot be read. A symlinked `user.js` is read through its resolved target for status, but a write is refused rather than replacing the link.
- `/click` and `/activate` append a click ledger row with the entrance, result, target kind and page id.

### Security

- OS entrances require a 24-hour HMAC token bound to the current origin; data routes require a DSH Peer, same-origin request, and `X-DDN-Client: 1`.
- The startup entry URL stays in memory and only appears in a `/click` redirect. Logs and the ledger never contain tokens, cookies, or notification bodies.

### Known limitations

- Installation uses the GitHub source. pnpm blocks the source build by default, so the profile must allow it unless a prebuilt tarball is used.
- The Linux D-Bus backend has not been tested against a real session bus.
- DSH Desktop page-level notifications and the Windows `dsh://open` Toast launch have not been exercised on a real desktop build; Windows may ignore the custom scheme.
- DSH Desktop paths have not been tested on a real desktop build.
- DSH Desktop without an attached page can only raise the shell window; `dsh://open` carries no session parameter.
- DSH Desktop native clicks have not been exercised end-to-end: Windows Toast reaches `/dnotify/click`, which reports `desktop-unsupported`; the `/dnotify/activate` raise-and-deliver path is covered by tests, not by a real desktop click.
- DSH 0.2.3 is inside the declared compatibility range but has not been exercised.
- DSH 0.2.2 has no public client entry for the Settings dialog, so the `settings-plugins` target reports unavailable instead of guessing at DOM.
- Windows Toast display costs roughly 600 ms per notification because the helper is a short-lived PowerShell process.
- Firefox on Windows: keep `alerts.useSystemBackend.windows.notificationserver.enabled=false`. With `false`, the click reaches the page and restores the window, but Windows does not grant the browser foreground permission, so the window may stay behind other applications. With `true`, the Windows Notification Server owns the click and the page/Service Worker never receives it; even the restore does not happen. The plugin keeps the `false` behavior and does not forge foreground rights.
- Windows native Toast clicks open a browser tab. Without an attached page that tab is the target; with an attached page it is a closable explanation tab that the browser will not let the page close.
