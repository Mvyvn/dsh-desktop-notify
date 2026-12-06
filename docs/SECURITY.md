# 安全

## 支持范围

当前维护 3.x。3.0 处于预发布阶段，安全修复进入最新 3.x 补丁版本。2.x 历史版本不在本分支，修复按实际影响单独评估。

## 报告漏洞

未修复的漏洞不公开披露。使用 GitHub Security Advisories 私密报告：

```text
https://github.com/Mvyvn/dsh-desktop-notify/security/advisories/new
```

报告包含：受影响版本、复现步骤、影响范围、是否需要本机访问权限，以及期望的披露时间。报告中不放入真实凭据、生产数据或他人隐私数据。

## 信任边界

插件有四个入口，每个入口的信任级别不同：

| 入口           | 凭据               | 能做什么                             |
| -------------- | ------------------ | ------------------------------------ |
| DSH 页面       | DSH Peer（Cookie） | 上报页面状态、接收投递、回报点击结果 |
| 系统通知点击   | HMAC 能力令牌      | 对单个目标触发一次激活               |
| 本机协议转发器 | HMAC 能力令牌      | 提交一次激活；只访问回环地址         |
| DSH 宿主       | 进程内上下文       | 订阅事件、注册路由、写账本           |
| 其它 DSH 插件  | 进程内 Cordis 服务 | 经 `desktopNotify` 推送；受 API 开关约束 |

系统通知与协议 URI 视为不可信输入；页面文本、会话标题与外部 URL 同样不可信。插件不信任 `X-Forwarded-*`，也不根据 User-Agent 做安全判断。

## 鉴权模型

- 每条路由显式声明 `anonymous`、`required` 或 `deny`；未知路径拒绝。
- OS 入口使用 HMAC-SHA256 令牌：`ddn1.<payload>.<signature>`。payload 绑定目标、受众（origin）、过期时间与随机 id；签名使用常量时间比较。
- 令牌密钥保存在 DSH 状态目录，权限 0600；不进入日志、通知、账本或配置。
- 数据路由要求 DSH Peer、同源来源与自定义请求头。跨站表单不能设置自定义头；跨站 fetch 触发预检，而插件不返回 CORS 头。
- `desktopNotify` 是进程内 Cordis 服务，不暴露 HTTP；插件页「对外 API」关闭后服务仍可读，但推送被拒绝。
- Web 无页面激活需要 DSH 的已认证入口；入口令牌是进程级完整访问凭据，只存内存，只出现在一次 302 的 `Location` 中。

## 输入与输出

- 请求体、令牌 payload、SSE 消息由 zod schema 校验；非法输入返回 problem+json，不进入执行路径。
- 长度限制在 shared 契约中定义：标题 200 码点、正文 500 码点、session id 200 字符、URL 2048 字符。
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

- Windows 原生后端在首次原生投递时向当前用户 HKCU 写入 AUMID 与兼容用的 `dsh-notify:` 协议注册；Toast 点击实际打开回环 `/dnotify/click`，不依赖该协议。注册内容不含通知正文或令牌，失败时按原生投递失败处理。
- DSH Desktop 页面使用 `dsh-app://app`；Service Worker 不可用，页面不能聚焦隐藏窗口。桌面端设计为由宿主通过 `dsh://open` 抬窗，有页面时再通过 SSE 投递目标；无页面时只抬窗，点击链尚未真机验证。
- 插件不伪造 Windows 前台权，不使用 `SendInput`、`ALT` 或 `AttachThreadInput`。
- Firefox 通知兼容性偏好只由 Firefox on Windows 触发，并且只接受从宿主本机回环地址到达、没有 `X-Forwarded-For` 的请求；远程浏览器不写宿主 profile、不重启宿主 Firefox。宿主不是 Windows 时不扫描 Firefox profile。`user.js` 超过 1 MiB、是符号链接或读取失败时拒绝写入并保留原文件；符号链接的目标仍会被读取用于显示当前值，成功写入使用临时文件原子替换。
- 不引入浏览器扩展；没有扩展时，原生通知点击无法选中已有后台标签，这是平台边界。

## 不在范围

- 已获得本机用户权限的攻击者读取进程内存或修改用户配置。
- DSH 自身的认证、会话隔离与插件加载器漏洞。
- 操作系统通知中心、Focus Assist 或桌面环境的策略行为。
- 第三方浏览器扩展、系统代理或输入法注入。
