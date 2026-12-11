# DSH 桌面通知（dsh-desktop-notify）

[![powered by DSH](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

DDN 为 DSH 会话事件推送桌面通知，并附带快捷跳转和聚焦静默。

## 兼容性

- DSH `0.2.2-rc.5`；声明兼容 `>=0.2.2-rc.1 <=0.2.3`；
- Node.js `24.9` 或更新版本；
- 支持平台 Windows 10/11、Linux；

## 通知格式

| 通知 | 标题 | 正文 |
| --- | --- | --- |
| 启动简报 | `🚀 DSH 插件启动简报` | `共有N个插件成功加载，N个插件运行异常，N个插件未启用[，N个插件可升级]` |
| 会话任务 | `✅ DSH 任务完成` | `工作区/会话名:结尾输出的首段内容` |
| 持久终端 | `🖥️ DSH 持久终端已启动` / `🖥️ DSH 持久终端已终止` | `工作区/会话名:持久终端名已启动` / `工作区/会话名:持久终端名已终止（终止原因）` |
| 会话终止 | `⛔ DSH 会话终止` | `工作区/会话名:终止原因` |
| 审批请求 | `⏳ DSH 等待你的确认` | `工作区/会话名:[工具]详情` |
| 等待回答 | `❓ DSH 等待你的回答` | `工作区/会话名:问题内容` |
| 操作被拒绝 | `🚫 DSH 操作被自动拒绝` | `工作区/会话名:[工具]原因` |
| 后台任务 | `🧰 DSH 后台任务结束` | `工作区/会话名:后台任务名已完成 / 失败 / 被终止` |
| 团队任务 | `🕒 DSH 团队任务待处理` / `✅ DSH 团队任务已完成` | `工作区/会话名:任务标题` |
| 上下文压缩 | `🗜️ DSH 上下文已压缩` | `工作区/会话名:上下文已智能压缩` |
| 子代理 | `🤖 DSH 后台子代理已完成` / `⏹️ DSH 后台子代理终止` | `工作区/母会话名:子代理名已完成` / `工作区/母会话名/子代理名:终止原因` |
| 目标状态 | `🎯 DSH 目标已完成` / `🎯 DSH 目标已阻塞` | `工作区/会话名:目标-已完成` / `工作区/会话名:目标（阻塞原因或已阻塞）` |
| 定时任务 | `⏰ DSH 定时任务已启动` | `工作区/会话名:定时任务标题或提醒提示词` |

## 安装

在 DSH 插件页中添加插件：

- **GitHub**：`https://github.com/YunAxis/dsh-desktop-notify`

或使用dsh-market安装，

GitHub 源安装会执行本仓库的 `prepare`，pnpm 默认拦截构建脚本可能导致安装失败，须允许执行自动化构建脚本。
Release 附件中的 `dsh-desktop-notify-<版本>.tgz` 是预构建包，安装时不执行构建脚本。

## 配置和诊断

### 动态双通知管线

| 项目 | 浏览器管线 | 原生管线 |
| --- | --- | --- |
| 投递方式 | 页面级 `Notification`，投递失败时由 Service Worker 重试 | Windows Toast/Linux D-Bus |
| 点击行为 | 留在页面内切换会话并恢复窗口 | Windows web 端打开回环页后转入 DSH，桌面端用 `dsh://open` 抬窗，Linux 在宿主进程内回调 |
| 页面关闭后 | 不再可用 | 仍可投递 |

### 默认配置

除「后台任务」在安装后默认关闭（档位为「聚焦DSH页面时静默」）外，其余事件默认开启并采用「聚焦对应会话时静默」；「启动简报」没有会话归属，固定为「从不静默」。逐项设置保存在 profile 的 `cordis.patch.yml`，修改后由 loader 就地重载。

### 浏览器通知权限

页面加载时若通知权限不是 `granted`，会弹出权限提醒弹窗；“设置”按钮请求浏览器通知权限。未授权时，浏览器通知被关闭并禁用，授权后自动恢复。

### Firefox 问题

仅 Firefox on Windows 显示「Firefox 兼容性设置」；只有浏览器与 DSH 宿主在同一台机器时可写入。「设置并重启」在默认 profile 的 `user.js` 写入 `alerts.useSystemBackend.windows.notificationserver.enabled=false` 的标记块，并先删除块外同名的 `user_pref` 行，保证标记块里的值生效；随后只关闭使用该 profile 的 Firefox 窗口并正常重启，其它 profile 的 Firefox 保持运行。「撤回并重启」把标记块里的值写回 `true`。关闭失败或进程仍在时需手动重启，插件不强杀。

浏览器与 DSH 不在同一设备时不写入宿主文件，也不重启宿主 Firefox，需要在该浏览器所在机器手动设置。

## 给其它插件调用（对外 API）

插件注册进程内 Cordis 服务 `desktopNotify`，提供 `push`、`pushAlways`、`notify` 与四态点击目标。完整契约、类型、错误码与示例见 [API.md](docs/API.md)。

## 开发

- 开发、测试与提交规则见 [CONTRIBUTING.md](docs/CONTRIBUTING.md)；
- 分层与路由见 [ARCHITECTURE.md](docs/ARCHITECTURE.md)；
- 对外 API 见 [API.md](docs/API.md)；
- 漏洞报告见 [SECURITY.md](docs/SECURITY.md)。

## 许可

GPL-3.0-or-later。版权归沐云Mvyvn（[@Mvyvn](https://github.com/Mvyvn)，[mvyvn@qq.com](mailto:mvyvn@qq.com)）与苏拾柒（[@seventeen-su](https://github.com/seventeen-su)，[seventeen_su@proton.me](mailto:seventeen_su@proton.me)）所有，详见 [COPYRIGHT](COPYRIGHT) 与 [LICENSE](LICENSE)。
