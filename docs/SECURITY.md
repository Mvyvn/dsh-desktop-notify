# 安全

## 支持范围

当前维护 3.x。3.0 处于预发布阶段，安全修复进入最新 3.x 补丁版本。2.x 历史版本不在本分支，修复按实际影响单独评估。

## 报告漏洞

未修复的漏洞不公开披露。使用 GitHub Security Advisories 私密报告：

```text
https://github.com/YunAxis/dsh-desktop-notify/security/advisories/new
```

报告包含：受影响版本、复现步骤、影响范围、是否需要本机访问权限，以及期望的披露时间。报告中不放入真实凭据、生产数据或他人隐私数据。

## 信任边界

插件有四个入口，每个入口的信任级别不同：

| 入口           | 凭据               | 能做什么                             |
| -------------- | ------------------ | ------------------------------------ |
| DSH 页面       | DSH Peer（Cookie） | 上报页面状态、接收投递、回报点击结果 |
| 系统通知点击   | HMAC 能力令牌（一次性） | 对单个目标触发一次激活               |
| 本机协议转发器 | HMAC 能力令牌（一次性） | 提交一次激活；只访问回环地址         |
| DSH 宿主       | 进程内上下文       | 订阅事件、注册路由、写账本           |
| 其它 DSH 插件  | 进程内 Cordis 服务 | 经 `desktopNotify` 推送；受 API 开关约束 |

系统通知与协议 URI 视为不可信输入；页面文本、会话标题与外部 URL 同样不可信。插件不信任 `X-Forwarded-*`，也不根据 User-Agent 做安全判断。

## 鉴权模型

- 每条路由显式声明 `anonymous`、`required` 或 `deny`；未知路径拒绝。
- OS 入口使用 HMAC-SHA256 令牌：`ddn1.<payload>.<signature>`。payload 绑定目标、受众（origin）、过期时间与随机 id；签名使用常量时间比较。
- 令牌一次性：`/click`、`/activate` 与原生激活共用一个 `jti` 账本，激活前占用，重放返回 409 `token-reused`。没有产生效果的尝试（页面刚断开、打开失败）归还预留，重试语义不变。预留追加写入 `$DSH_HOME/state/dsh-desktop-notify/consumed.jsonl`（0600，写入后 fsync）并在启动时重放，所以重启前用过的令牌在重启后仍被拒绝；重放时清理过期记录，崩溃留下的半行记录被丢弃。有效预留达到 4096 条，或日志不可读、不可写、含损坏的完整行时按 fail-closed 返回 503 `token-store-unavailable`，不淘汰仍有效的记录；恢复方式是修复或删除该日志后重启，删除等于放弃跨重启的重放保护。
- 令牌密钥保存在 DSH 状态目录，权限 0600；不进入日志、通知、账本或配置。读取时先 `lstat` 拒绝符号链接（含 Windows 重解析点），再按描述符校验设备/文件标识与单一硬链接；POSIX 上还要求当前用户所有、权限 0600（宽松时 `fchmod` 收敛），Windows 上由状态目录 ACL 承担属主隔离。不符合的文件被替换而不是信任。
- 数据路由要求 DSH Peer、同源来源与自定义请求头。跨站表单不能设置自定义头；跨站 fetch 触发预检，而插件不返回 CORS 头。
- `desktopNotify` 是进程内 Cordis 服务，不暴露 HTTP；插件页「对外 API」关闭后服务仍可读，但推送被拒绝。
- Web 无页面激活需要 DSH 的已认证入口；入口令牌是进程级完整访问凭据，只存内存，且只出现在一次 `302` 的 `Location` 中。SSE 投递的 `deepLink` 与 `navigate` 命令面向已连接的页面，使用裸 origin 深链，不携带入口令牌：页面已有会话，令牌在那里只是额外暴露面。`302` 无法做同样的区分——新标签页无法证明它的 Cookie 仍然有效，旧会话在宿主重启后失效时仍需入口令牌换会话——因此保留带凭据跳转，响应带 `cache-control: no-store` 与 `referrer-policy: no-referrer`。插件晚加载时从根路径 `?token=` 交换补捕获，但请求本身不是凭据：只有未携带 DSH 会话 Cookie 的请求、且宿主以 2xx/3xx 结束该响应，才提升为入口基址；401 或中断的连接不生效。

### 回环 URL 中的令牌

- OS 通知的点击地址是 `http://127.0.0.1:<port>/dnotify/click?t=<令牌>`。令牌只在这种情况下进入 URL 查询串，不出现在通知正文、页面文本或账本中。
- 令牌有效期 24 小时，且只能使用一次；第二次请求返回 409 `token-reused`。响应带 `cache-control: no-store` 与 `referrer-policy: no-referrer`。
- 插件日志按敏感字段名与 `ddn1.` 前缀脱敏；宿主或中间代理自身的访问日志不在插件控制范围内，需要关闭 URL 记录时在宿主侧处理。代码审查确认：插件自身的日志字段只有事件名、错误名、页面 id、计数与原因，不记录请求 URL、查询串或令牌；点击账本只记录 clickId、入口、结果、目标类型与页面 id。
- `/click` 与 `/activate` 的 302 目标只包含 DSH 入口 URL 与 `#dsh-notify=` 片段，不携带插件自己的能力令牌。

### 本机文件与进程边界

- 令牌密钥、状态目录与 Firefox profile 的写入都先确认目标身份；路径解析与权限检查见上。
- 重启 Firefox 时只关闭“进程名为 firefox、可执行文件是绝对路径下仍存在的 firefox.exe”的窗口，并用同一份 exe 启动；窗口类名本身不作为身份证明。
- `powershell.exe` 与 `reg.exe` 使用 `%SystemRoot%` 下的绝对路径，不经过 `PATH` 查找；缺少该环境变量时回退为程序名。
- Windows Toast 展示经过并发上限（3 并发、8 排队、5 秒等待）；注册失败后 30 秒内不重试，避免循环调用放大为进程风暴。

## 输入与输出

- 请求体、令牌 payload、SSE 消息由 zod schema 校验；非法输入返回 problem+json，不进入执行路径。
- 长度限制分两层：公开 `desktopNotify` API 按标题 160、正文 400 个 Unicode 码点截断；内部协议与 DSH 事件投递使用 shared 契约的 200/500 码点（`LIMITS.titleCodePoints`/`LIMITS.bodyCodePoints`）。两组数字服务于不同层，不能互相代入；session id 200 字符、URL 2048 字符对两层都适用。
- 外部 URL 只接受 `http:`/`https:`；拒绝 `javascript:`、`data:`、`file:` 与空主机。
- Toast XML、HTML、JSON、D-Bus 与日志分别编码；用户文本不进入命令、脚本或 HTML 模板。
- 启动外部程序使用参数数组，不经过 shell。

## 凭据与隐私

- 仓库不包含 `.env`、令牌、Cookie、证书、私钥、会话日志、通知正文或用户数据。
- 日志与账本不记录完整 URL、令牌或 Cookie；日志器在写入前执行正则替换与 pino redact。
- 提交内容不包含他人的个人路径、主机名、内网地址或联系邮箱；维护者的公开署名与联系邮箱只出现在 README、COPYRIGHT 等署名文件中。
- 报告安全问题时不附带真实用户数据；复现使用合成样本。

## 依赖

- 运行时依赖锁定在 lockfile；`npm audit --omit=dev` 的 high/critical 阻断发布。
- 构建工具使用精确版本；不使用 `postinstall` 执行网络下载。
- 新增运行时依赖需要说明用途、失败边界与替代方案；依赖升级独立提交。

## 平台约束

- Windows 原生后端在首次原生投递时向当前用户 HKCU 写入 AUMID，并在后台注册兼容用的 `dsh-notify:` 协议；协议键写入 `Owner` 标记，发现属于其它程序时报告冲突而不覆盖，`/dnotify/uninstall-windows` 在确认后只删除本插件所有的键。宿主还把当前监听端口写入 `%LOCALAPPDATA%\dsh-desktop-notify\activate-port`，协议转发脚本只向该端口发送令牌，URI 端口不符即拒绝，避免任意页面借协议把令牌导向其它回环端口。无按钮通知只依赖 AUMID；协议注册失败不阻断显示，由 `/status` 报告 click 失败阶段。Web 运行时的 Toast 点击实际打开回环 `/dnotify/click`，不依赖该协议；桌面端 launch 为 `dsh://open`，宿主未注册该入口时 launch 记为 `unavailable`，Toast 显示但点击不生效。注册内容不含通知正文或令牌。
- DSH Desktop 页面使用 `dsh-app://app`；Service Worker 不可用，页面不能聚焦隐藏窗口。桌面端设计为由宿主通过 `dsh://open` 抬窗，有页面时再通过 SSE 投递目标；无页面时只抬窗，点击链尚未真机验证。
- 插件不伪造 Windows 前台权，不使用 `SendInput`、`ALT` 或 `AttachThreadInput`。
- Firefox 通知兼容性偏好只由 Firefox on Windows 触发，并且只接受从宿主本机回环地址到达、没有 `X-Forwarded-For` 的请求；远程浏览器不写宿主 profile、不重启宿主 Firefox。宿主不是 Windows 时不扫描 Firefox profile。`user.js` 超过 1 MiB、是符号链接或读取失败时拒绝写入并保留原文件；符号链接的目标仍会被读取用于显示当前值，成功写入使用临时文件原子替换。
- 不引入浏览器扩展；没有扩展时，原生通知点击无法选中已有后台标签，这是平台边界。

## 不在范围

- 已获得本机用户权限的攻击者读取进程内存或修改用户配置。
- DSH 自身的认证、会话隔离与插件加载器漏洞。
- 操作系统通知中心、Focus Assist 或桌面环境的策略行为。
- 第三方浏览器扩展、系统代理或输入法注入。
