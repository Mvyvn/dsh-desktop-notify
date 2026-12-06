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
| 会话终止 | `⛔ DSH 会话终止` | `工作区/会话名:用户中止 / 母会话中止 / 会话已关闭 / 被 hook 中止（原因） / 出错（原因） / 异常中断（原因） / 达到输出 token 上限 / 回合被阻塞` |
| 等待确认 | `⏳ DSH 等待你的确认` | `工作区/会话名:[工具]（详情）` |
| 后台任务 | `🧰 DSH 后台任务结束` | `工作区/会话名:后台任务名已完成 / 失败 / 被终止` |
| 团队任务 | `🕒 DSH 团队任务待处理` / `✅ DSH 团队任务已完成` | `工作区/会话名:任务标题` |
| 上下文压缩 | `🗜️ DSH 上下文已压缩` | `工作区/会话名:上下文已智能压缩` |
| 子代理 | `🤖 DSH 后台子代理已完成` / `⏹️ DSH 后台子代理终止` | `工作区/母会话名:子代理名已完成` / `工作区/母会话名:子代理名:已终止 / 出错 / 超时 / 达到 token 上限 / 拒绝执行 / 异常终止（原因）` |
| 目标状态 | `🎯 DSH 目标已完成` / `🎯 DSH 目标已阻塞` | `工作区/会话名:目标-已完成` / `工作区/会话名:目标（阻塞原因或已阻塞）` |
| 定时任务 | `⏰ DSH 定时任务已启动` | `工作区/会话名:定时任务标题或提醒提示词` |

## 安装

在 DSH 插件页中添加插件：

- **GitHub**：`https://github.com/Mvyvn/dsh-desktop-notify`
- **npm**：`@mvyvn/dsh-desktop-notify`（发布后可用）

或使用 dsh-market 安装。GitHub 源安装会请求执行自动化构建脚本，拒绝时安装失败。

## 配置和诊断

### 浏览器通知权限

页面加载时若通知权限不是 `granted`，会弹出权限提醒弹窗；“设置”按钮请求浏览器通知权限。未授权时，浏览器通知被关闭并禁用，授权后自动恢复。

### Firefox 问题

仅 Firefox on Windows 会显示「Firefox 兼容性设置」。「设置并重启」会把 `user_pref("alerts.useSystemBackend.windows.notificationserver.enabled", false)` 写入**默认 profile 的 `user.js`** 的标记块，再将 Firefox 关闭并用同一 profile 的 `-new-tab` 重新打开当前 DSH 页面；关闭失败或进程仍在时报告失败，由用户手动重启，不强杀。插件不修改其它偏好，也不接受客户端提供的路径。该设置只在 Windows 上提供，Linux 上的 Firefox 不读取这个偏好。该偏好只影响 Windows 的 Notification Server。在 Windows 上该值为 `true` 时，浏览器通知将被关闭并禁用。

## 给其它插件调用（对外 API）

插件注册进程内 Cordis 服务 `desktopNotify`，提供 `push`、`pushAlways`、`notify` 与四态点击目标。完整契约、类型、错误码与示例见 [API.md](docs/API.md)。

## 开发

- 开发、测试与提交规则见 [CONTRIBUTING.md](docs/CONTRIBUTING.md)；
- 分层与路由见 [ARCHITECTURE.md](docs/ARCHITECTURE.md)；
- 漏洞报告见 [SECURITY.md](docs/SECURITY.md)。

## 许可

GPL-3.0-or-later。版权归沐云Mvyvn（[@Mvyvn](https://github.com/Mvyvn)，[mvyvn@qq.com](mailto:mvyvn@qq.com)）与苏拾柒（[@seventeen-su](https://github.com/seventeen-su)，[seventeen_su@proton.me](mailto:seventeen_su@proton.me)）所有。详见 [COPYRIGHT](COPYRIGHT) 与 [LICENSE](LICENSE)。
