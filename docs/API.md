# 对外 API

本文是 `desktopNotify` 的完整开发契约。面向用户的安装、配置与通知格式在 [README](../README.md)；分层与路由边界在 [ARCHITECTURE](ARCHITECTURE.md)。

## 服务与生命周期

插件在宿主进程内注册一个 Cordis 服务：

```js
const desktopNotify = ctx.get('desktopNotify')
if (!desktopNotify) return
```

调用方也可以声明硬依赖：

```js
export const inject = ['desktopNotify']
```

服务随插件卸载撤回。仍持有旧服务引用的调用方会收到 `unloaded`。服务对象在插件页「对外 API」关闭后仍然可读，但所有推送都会被拒绝。该服务不新增 HTTP 路由，也不接受网络调用；跨进程调用不属于本契约。

## 版本与能力

`apiVersion` 当前为 `1.2.0`。调用方按 `capabilities` 探测能力，不按版本号猜测行为。从 `1.2.0` 起能力列表只增；相对 v2 的 `1.1.0`，本实现移除了 `led.*` 与 `dialog.four-state`。

```js
if (desktopNotify.capabilities.includes('click.session')) {
  // 当前实现支持会话点击目标
}
```

`led` 是 v2 的串口灯控制面；本实现没有该功能，属性固定为 `null`。调用方必须判空。

能力清单的当前含义：

| 能力 | 含义 |
| --- | --- |
| `push` / `pushAlways` / `notify` | 三个方法可用。 |
| `click.session` / `click.page` / `click.page.plugins` / `click.url` / `click.legacy-url` | 四态点击目标与旧 `url` 字段。 |
| `web-notification` | 页面级浏览器通知；浏览器写入失败不跨通道补发。 |
| `native-notification` | Windows Toast 或 Linux D-Bus 原生通道。 |

## 载荷

`push`、`pushAlways`、`notify` 接受同一个对象：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `title` | `string` | 是 | 标题；空标题使整个载荷无效。按 160 个 Unicode 码点截断。 |
| `message` | `string` | 否 | 正文；按 400 个 Unicode 码点截断。 |
| `urgency` | `'low' \| 'normal' \| 'critical'` | 否 | v2 兼容字段；当前接受但不改变通道或系统优先级。 |
| `sessionId` | `NotifySessionRef` | 否 | 只参与聚焦门控；最多取前 16 个 id，超出部分忽略；单个 id 超过 200 字符使载荷无效。 |
| `click` | `NotifyClick \| null` | 否 | 点击目标；不传或 `null` 表示不可点击。 |
| `url` | `string` | 否 | 旧字段；仅在 `click` 缺失或为 `null` 时等价于 URL 点击目标。 |
| `v` / `apiVersion` | `string` | 否 | 调用方声明的协议版本；`v` 优先。只比较主版本，回带值最多 32 字符。 |

未知字段忽略。文本中的控制字符和连续空白折叠为一个空格。标题与正文都是纯文本，不解释 HTML 或 Markdown。

`sessionId` 与 `click` 是两件事：前者只决定“用户正在看对应会话时是否静默”，后者只决定“点击后打开什么”。两者可以指向不同会话；省略 `click` 时，通知仍然可以带 `sessionId` 做门控。

## 方法

### `push(item): boolean`

走聚焦门控，返回是否已接受投递。以下情况返回 `false`：载荷无效、API 开关关闭、命中 1.5 秒去重窗口、被静默、通道被关闭或缺少原生后端。

### `pushAlways(item): boolean`

跳过聚焦门控和 1.5 秒去重，仍受 API 开关与浏览器/原生通道配置约束。原生后端的探测或显示失败发生在入队之后，只记录日志与计数。它不写入去重窗口，因此不会让后续 `push` 误判为重复。

### `notify(item): NotifyApiOutcome`

与 `push` 走同一路径，但返回结构化结果。调用方需要区分“载荷无效”“被静默”“重复”“通道不可用”时使用本方法。

## 结果

```ts
interface NotifyApiOutcome {
  ok: boolean
  queued: boolean
  silenced: boolean
  reason: NotifyApiReason
  apiVersion: string
  unsupportedVersion: boolean
}
```

- `ok`：载荷成功归一且 API 开关允许尝试。载荷无效或适配器内部异常时为 `false`。
- `queued`：通知已被接受投递。浏览器通道表示 SSE 已写入；原生通道表示宿主已接管异步显示。原生显示失败只记录日志与计数，不会回写已经返回的结果。
- `silenced`：聚焦门控抑制了本次通知。
- `reason`：入队时为空字符串；否则是稳定错误码。
- `apiVersion`：回带调用方声明的版本；未声明时为当前版本。
- `unsupportedVersion`：调用方声明的主版本高于当前实现时为 `true`。通知仍会尽力投递，调用方可据此降级。

### 错误码

| `reason` | 含义 |
| --- | --- |
| `''` | 已入队。 |
| `invalid-payload` | 标题为空、`sessionId` 单项超长、click 结构无法归一。 |
| `api-disabled` | 插件页「对外 API」已关闭。 |
| `duplicate` | 1.5 秒内出现相同标题、正文、click 与 session 列表；仅 `push` / `notify`。 |
| `silenced` | 聚焦门控命中。 |
| `kind-disabled` | 外部 intent 绕过了 API 适配器，被 notifier 的 kind 门禁拒绝；正常调用不会出现。 |
| `page-gone` | 浏览器通道选中的页面在写入前断开。 |
| `native-disabled` | 原生通道被配置关闭。 |
| `backend-missing` | 当前平台没有可用的原生后端。 |
| `origin-unavailable` | 无法取得宿主 origin 或生成点击令牌。 |
| `internal` | 适配器自身异常；服务不会把异常抛给调用方。 |
| `unloaded` | 插件已卸载，持有旧服务引用的调用方不能再投递。 |
| `dropped` | 未归类的投递失败。 |

错误码是稳定契约。后端返回的 `registration-failed`、`timeout`、D-Bus 错误等文本不会直接暴露给调用方。

## 点击目标

| `click` | 点击后 |
| --- | --- |
| 不传 / `null` / `{ type: 'none' }` | 不跳转；原生通知不注册点击动作。 |
| `{ type: 'session', sessionId }` | 跳到该会话。 |
| `{ type: 'page', page: 'plugins' }` | 打开侧边栏插件页。 |
| `{ type: 'url', url: 'https://…' }` | 用系统默认浏览器打开外部地址。 |

`page` 当前只接受 `plugins`。v2 的 `settings-plugins` 没有客户端入口，不再对外提供；传入该值会按不可点击处理。URL 只接受 `http:`/`https:`，拒绝带用户名或密码的地址。结构无法识别时按不可点击处理，不猜测意图。

旧字段 `url` 只在 `click` 缺失或为 `null` 时生效；`click` 存在但结构错误时不会回退到 `url`。

## 示例

```js
const desktopNotify = ctx.get('desktopNotify')
if (!desktopNotify) return

const result = desktopNotify.notify({
  title: '构建完成',
  message: '全部通过',
  sessionId: session, // 只参与门控，可以是会话对象
  click: { type: 'session', sessionId: session.id },
})

if (!result.queued && result.reason === 'silenced') {
  // 用户正在看对应会话，按产品语义不重复提醒
}
```

强制提醒：

```js
desktopNotify.pushAlways({
  title: '磁盘告急',
  message: '剩余空间低于 5%',
  click: { type: 'url', url: 'https://example.com/runbook' },
})
```

## 与 v2 的差异

- API 版本为 `1.2.0`，新增稳定错误码与 `click.page.plugins` 能力，相对 v2 的 `1.1.0` 移除 `led.*` 与 `dialog.four-state` 能力；`push`/`pushAlways` 的布尔语义保持不变。
- `settings-plugins` 页面目标不再公开；`page:plugins` 仍然可用。
- `led` 固定为 `null`，没有串口控制面。
- `urgency` 接受但不改变行为；本实现没有按紧急度切换通道的能力。
- 原生显示是异步的；`queued: true` 表示宿主已接受，不表示系统已经显示成功。
- 标题/正文截断、1.5 秒去重窗口和 16 个 session id 上限是当前实现的硬边界。
- 标题 160、正文 400 个 Unicode 码点是公开 API 的归一化边界；内部通知协议按 shared 契约的 200/500 码点（`LIMITS`）截断。两组数字服务于不同层，不能互相代入；session id 200 字符、URL 2048 字符对两层都适用。

## 实现边界

- 适配器只做载荷归一、API 开关、去重与 `notifier.enqueue` 调用；lane、静默、原生可用性与点击目标由既有模块决定。
- 服务不新增 HTTP 路由、不重试、不跨 lane 补发。一次调用最多产生一个投递尝试。
- 所有集合有上限；`notify` 捕获归一与 notifier 异常，返回 `internal` 而不是把异常抛给其它插件。
- 类型定义从包入口导出：`NotifyApi`、`NotifyApiItem`、`NotifyApiOutcome`、`NotifyApiReason`、`NotifyClick`、`NotifySessionRef`、`NotifyUrgency`、`NOTIFY_API_VERSION`、`NOTIFY_API_CAPABILITIES`。
