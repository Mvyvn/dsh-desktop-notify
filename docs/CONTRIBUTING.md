# 参与开发

本文是 v3 的施工契约。代码、测试、提交与子代理任务按本文执行；与本文冲突的做法先改本文，再改实现。

## 环境

- Node.js 24.9 或更新版本
- npm 12 或更新版本
- Windows 10/11 或 Linux
- DSH 0.2.2-rc.5（兼容 `>=0.2.2-rc.1 <=0.2.3`）

## 仓库结构

```text
src/
  index.ts             宿主入口，只导出宿主半区
  shared/              双端契约、ID、版本，无 IO
  domain/              纯策略，无 IO/框架/三方包
  host/
    routes/            HTTP/SSE 端点与准入辅助
    native/            后端端口、Win32 Toast、Linux D-Bus、平台选择
    *.ts               令牌、注册表、SSE、通知编排、激活器、账本、自检
  client/              浏览器半区与 Service Worker 入口
tests/
  shared/              纯契约与编解码
  domain/              领域真值表
  host/                路由契约、令牌、SSE、原生边界
  client/              presence、SSE 解析、Service Worker 编排
  security/            令牌越权与输出注入回归
scripts/               构建、检查脚本
assets/                通知点击脚本等静态资源
locale/                插件元数据与本地化
docs/                  面向开源开发者的精简文档
```

新增文件按职责放入对应目录；根目录与 `src/` 顶层不接收临时文件。实验代码进入 `src/experimental/<name>/`，不进入发布路径。

## 快速检查

```bash
npm ci
npm run verify
```

`verify` 依次执行格式与类型检查、依赖方向检查、单测、构建与性能预算检查（`check:budget`）。CI 使用同一命令。

## 质量优先级

**安全 = 稳定 = 高效 > 可维护性 > 成本。**

三者同级，冲突时按以下顺序裁决：

1. 安全问题不进入“后续版本”清单；发现即修，或关闭相关能力。
2. 稳定性优先于单次延迟优化；性能优化不得降低可恢复性。
3. 性能优化必须带测量数据、预算与回退条件；预算写在 `perf-budget.json`，`npm run check:budget` 在 `verify` 内执行。

## 架构规则

- 依赖方向：`shared <- domain <- host <- src/index.ts`，`shared <- client`。
- `src/domain` 只依赖 `shared` 与标准库；不 import `node:*`、DOM、pino、zod 或任何三方包。
- `src/shared` 不 import `node:*`、DOM、其它层或三方包。
- `src/host` 不 import `src/client`；`src/client` 不 import `host`、`domain`、`node:*`。
- 具体实现只在组合根创建；其它模块通过构造参数接收端口。
- 一个事实只有一个写者；跨模块通过命令或事件传递，不共享可变单例。
- 深模块优先：接口窄、内部厚；不为单一调用点增加抽象。
- `npm run check:arch` 必须通过；新增层或例外同时改 `scripts/check-layers.mjs` 与 `docs/ARCHITECTURE.md`。

## 事件驱动与无轮询

“事件驱动”是硬约束，不是风格描述。

禁止：

- `setInterval`，包括 `node:timers`、`globalThis.setInterval` 与 polyfill。
- 递归 `setTimeout` 用于周期性检查状态。
- 定时轮询文件、进程、窗口、会话、权限、版本或通知队列。
- 为页面 presence 单独开定时器或独立周期请求；唯一允许的在线证明是由传输层 keepalive 驱动的心跳，它只说明页面还活着，不说明用户在看。
- 为了“兜底”保留第二条定时检查路径。

允许：

- 单次 `setTimeout`/`AbortSignal.timeout`：防抖、合并窗口、请求超时、退避重试的单个延迟。必须可取消、有上限，并在 dispose 时清除。
- SSE 的 `: ping` 注释保活：穿过中间层空闲超时；页面收到注释时按“距上次上报是否超过 `presenceBeatMs`”决定是否回一次 `beat` 上报，因此空闲页面也只有一个已有连接上的低频写，没有新定时器。
- 操作系统或浏览器提供的事件回调：`focus`、`blur`、`visibilitychange`、`pagehide`、`notificationclick`、D-Bus `ActionInvoked`、SSE `close`；键入、单击、滚轮与滚动只允许写一个“有输入”标志位，由下一次上报携带，不在事件里发请求。
- `EventSource` 自带重连；重连触发只来自 `online`、`visibilitychange`、连接错误，不来自定时器。

重连与等待：

- 页面重连成功后发送一次全量状态，补偿断线期间漂移。
- 等待客户端服务就绪使用事件或单次超时，不使用 100ms 轮询。
- 退避重试最多 3 次，带 jitter 与总预算；业务点击不自动重试。

检查：

- `grep -R "setInterval" src` 必须为空。
- 测试用注入时钟代替假定时器，断言 dispose 后没有残留回调。

## 类型与输入边界

- `any` 计数为零；外部输入先归一到 `unknown`，再由 zod schema 校验。
- zod schema 是协议类型的唯一真源，TypeScript 类型用 `z.infer` 派生，不手写重复接口。
- 错误以返回值建模（`Result`/判别联合）；异常只在入口层捕获并转成 problem+json。
- 不用非空断言掩盖缺失；`noUncheckedIndexedAccess` 与 `exactOptionalPropertyTypes` 保持开启。
- 公共 API 的字段只增不改；破坏性变更走版本线与迁移文档。

## 安全

- 每条 HTTP 路由显式声明鉴权策略，未知路径拒绝；不依赖框架默认值。
- OS 入口使用 HMAC 能力令牌，绑定目标、受众与过期时间；令牌只存内存或 0600 状态文件。
- 数据路由要求 DSH Peer、同源来源与自定义请求头；跨源表单不能触发写操作。
- 所有外部字符串按输出位置编码：JSON、HTML、Toast XML、D-Bus、日志分别处理。
- 禁止 `shell` 拼接、`eval`、`new Function`、`innerHTML` 处理通知文本。
- 日志与账本脱敏：不记录令牌、Cookie、Authorization、通知正文或完整 URL。
- 依赖变更进入 lockfile；`npm audit --omit=dev` 的 high/critical 阻断发布。
- 提交内容不包含个人路径、主机名、内网地址、凭据或用户数据。

## 错误、超时与降级

- 每个出站调用都有超时：原生后端 ≤2s，HTTP ≤1.5s，文件读取 ≤500ms。
- 队列、缓存、注册表、账本都有上限与淘汰策略；禁止无界数组或 Map。
- 单个页面或后端故障不影响其它页面；失败记录事件并降级。
- 重试只用于幂等读取；通知投递与点击不自动重试。
- 进程级异常不因单次请求退出；入口捕获并返回通用错误，细节进日志。
- dispose 按逆序释放：订阅、连接、定时器、平台句柄、文件句柄。

## 性能预算

| 指标                 | 预算         |
| -------------------- | ------------ |
| 事件到通知 API 调用  | p99 < 100ms  |
| 浏览器点击到会话切换 | p99 < 1s     |
| 宿主常驻内存         | < 30MB       |
| 页面记录             | ≤64          |
| 每页面 SSE 队列      | ≤16 条       |
| 点击账本             | 5 × 1MB 轮转 |
| 启动自检             | < 50ms       |

热点路径的往返次数在实现前写清；超过 3 次需要拆分或说明。性能优化提交附测量命令与前后数据。

## 可观测

- 结构化日志使用固定事件名：`plugin.started`、`lane.decided`、`delivery.browser`、`delivery.native`、`click.entry`、`click.result`。
- 一次点击由 `clickId` 串起：entry、admission、plan、result。账本按 clickId 聚合。
- 启动自检覆盖版本、DSH 版本、令牌密钥、路由表、SW 资源、原生后端与入口 URL；失败写入 `/status`。
- 不引入指标系统；计数在进程内单调递增，重启清零。

## 测试

- 框架：vitest；测试目录与 `src/` 分层对应。
- 纯函数：逐条锁不变量；domain 行覆盖率 ≥90%。
- 属性测试：`fast-check` 覆盖目标编解码往返、lane 真值表、选页单调性。
- 路由契约：真实 webServer 起在回环端口，覆盖匿名/有凭据/坏令牌/跨源矩阵。
- 集成测试使用假页面连接与假平台后端；平台能力必须另有真机冒烟，不以 mock 宣称支持。
- 修复缺陷时先写失败用例，再修实现。
- 没有运行的检查不写成已验证；报告附命令、最后一行输出与退出码。

## 命名、文件与注释

- 名称陈述职责：`planActivation`、`pickDeliveryPage`、`decideLane`，不用 `handleData`、`utils`、`helpers`。
- 函数 ≤80 行、参数 ≤5、嵌套 ≤5；文件 ≤1000 行。超限先拆分职责，不按行数切块。
- 一个文件一个职责；文件名不含 `part1`/`utils` 这类无职责词。
- 共享目录只放跨功能原语，不放单一功能逻辑。
- 注释只保留四类：类型系统表达不了的不变量、反直觉取舍、外部系统的怪癖、安全/法律边界。删除复述名称、变更叙事、注释掉的旧代码与无主 TODO。
- 代码注释使用英文；面向用户的文档与界面文案使用中文（本地化文件除外）。

## 发布

1. `npm run verify` 退出码 0。
2. 版本号提交为 `chore(release): <version>`，`package.json`、`package-lock.json` 与 `src/shared/version.ts` 同步；`npm pack --dry-run` 确认 `package/lib/` 在包内。
3. 推送 tag（`v<version>`）；`Release` 工作流在 tag 上执行 `verify`，打包并把 `dsh-desktop-notify-<version>.tgz` 附加到该 Release。
4. 发布 GitHub Release 后执行 `npm publish`（启用 2FA 时加 `--otp <code>`）；`publishConfig` 固定 public 访问与 `latest` 标签，不需要再传 `--access` 或 `--tag`。
5. npm 包与 Release 附件来自同一份预构建产物，安装时不执行本仓库的 `prepare`。

## Git 与提交

- 分支前缀限定 `feat/`、`fix/`、`docs/`、`refactor/`、`chore/`；分支名描述工作内容。初始化分支 `refactor/v3-rewrite` 是一次性例外，后续分支不重复版本号命名。
- 提交信息：`type(scope): subject`，`type` 取 `feat|fix|docs|refactor|test|chore|perf|build|ci|style|revert`；subject 使用中文或英文均可，≤72 字符，句尾不加句号。
- 正文使用编号列表与真实换行：

```text
fix(notify): 修复页面投递失败后的双发

1. 复现条件与根因。
2. 修复方式与受影响范围。
3. 新增回归测试与验证命令。
```

- 一个提交只做一件事；结构变更与行为变更分开。
- 不提交 `lib/`、`node_modules/`、日志、账本、`docs/v3/`、`AGENTS.md` 或任何本地研究资料。
- 不提交密钥、令牌、Cookie、个人路径或用户数据。
- 提交前运行 `npm run verify`；提交后不擅自 push、rebase 或改写已推送历史。

## 子代理协作

任务分配必须包含以下字段；缺一项视为无效分配：

```text
Timeline: tree=<tree-id>; tasks=<task-ids>
Scope: <允许写入的文件/目录>
Done when: <一条能证明完成的命令>
Verify: <要求贴出的命令与最后一行输出>
Forbidden: git commit；越出 Scope；改公共接口；安装依赖
Report: 改动文件与行数 | 主动放弃的内容 | 验证输出
```

规则：

- 子代理不提交；工作树保持 dirty，由根代理审 diff、重跑验证并提交。
- 写作用域不相交；两个代理不同时写同一文件。
- 子代理没有长期记忆工具；结论、证据与未决项由根代理写入 OMB。
- 子代理报告“已通过”不构成证据；根代理重跑同一条命令。
- 等待用完成通知，不轮询子代理状态。

## 完成定义

一项任务完成需要同时满足：

1. `npm run verify` 退出码 0，且输出附在报告里。
2. 新增或修改的行为有对应测试；缺陷修复有回归用例。
3. `npm run check:arch` 无违规；没有新增 `any`、`setInterval`、无界集合或未设超时的出站调用。
4. 安全边界与错误路径有测试或明确的人工验证记录。
5. 文档中的命令、路径与事实和代码一致；未验证项明确标注。
6. 提交信息符合本文格式，提交内容不包含被禁止的文件。
