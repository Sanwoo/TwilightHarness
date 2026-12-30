# ADR-0037: 日程 Agent 管理、管理台、后台启动与本地 API 日程管理

- 状态：已接受；P3 `manageSchedules` 与本地 API 日程管理端点已由 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 取代移除，P0–P2 继续有效
- 日期：2026-12-28
- 影响范围：`packages/shared/src/schedules/schedule.ts`、`packages/shared/src/shell/automation-api.ts`、`apps/desktop/src/automation/schedules/schedule-tools.ts`、`schedule-service.ts`、`schedule-ipc.ts`、`apps/desktop/src/automation/api/*`、`apps/desktop/src/app/automation-api-schedules.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/app/{bootstrap,recovery,quit-flow,profile-resources-assembly}.ts`、`apps/renderer/src/automation/*`、`apps/renderer/src/settings/automation-api-settings.tsx`、测试与文档

## 背景

既有定时日程已具备服务层 pause/reconfirm/runNow、运行历史收件箱与本地自动化 HTTP API，但 Agent 工具无法管理周期暂停/恢复/立即运行，列表摘要和确认边界不足，手建入口默认目标不符合项目级/会话级场景；Renderer 缺少统一管理台与全局未读入口；桌面只能启动可见窗口；本地 HTTP API 仅能立即运行，且无法显式关闭日程管理能力。为在不引入云端、新 HTTP 依赖或扩大默认权限的前提下补齐日常使用与验收路径，需要在既有信任边界内扩展。

## 决策

### P0：Agent 工具与编辑器

- `scheduleToolSchemas` 的 `schedule_create`/`schedule_update` 支持完整选择器（含 `rrule`）、可选 `policy` 与 new-session `executionPolicy`；新增 `schedule_pause`、`schedule_resume`、`schedule_run`（仅 `{ id }`）。Agent 第一阶段不开放 command/script：工具 schema 拒绝 command/script target，写操作按 id 查询时过滤并可读拒绝 command/script 日程。
- `schedule_list` 返回当前项目 session/new-session 安全摘要（不含 prompt/runs 或 command/script 内容）；所有写操作继续经 `resources.confirmation` 主窗口原生确认，确认后重检 scope/generation、权限、任务/记录/目标/模型路由与策略绑定。pause 复用 `schedulePauseConfirmation`；resume 复用 reconfirm 确认与 `renewRecurringScheduleRecord`（仅 inactive 周期、拒绝过期/达 maxRuns、不补跑错过的 occurrence）；run 复用 `runSchedule` 语义（拒绝 pending/inactive/过期/达 maxRuns，手动运行不计 maxRuns）。group/pending/fake/一次性等边界均拒绝且不弹确认。
- Renderer 编辑器补齐快捷预设（1 小时后、每小时、每天 09:00、工作日 09:00）、最多 3 次未来 occurrence 预览和折叠策略高级选项；创建默认目标修正为项目级默认 `new-session`、会话内预选当前会话及对应项目；目录 `ScheduleDirectorySchema` 增加可选 `unreadCount`，基于运行历史未读/未归档记录按项目/会话聚合。侧栏与页面入口轮询目录以在对话工具创建/运行后刷新并展示未读角标。

### P1：`/scheduled` 管理台

- 新增顶层 `/scheduled` 路由与懒加载 `ScheduledPage`，侧栏入口 `ScheduledNavItem` 显示全局未读角标。页面提供项目选择器，页面内保留“新建日程”编辑器入口；按“活跃日程 / 已暂停 / 事件触发器 / 收件箱”四个分区复用既有 `SchedulesDirectoryList`、`ScheduleEventTriggersPanel`、`ScheduleHistoryPanel` 与确认/编辑逻辑。不新增独立数据模型或 IPC。

### P2：无窗口后台启动与窗口恢复

- `bootstrapDesktop` 解析 `--background` / `--hidden`：单实例锁与 Profile/Runtime/托盘初始化照常执行；存在托盘或 macOS Dock 恢复入口时跳过首次 `createWindow`，以 background-ready 进入 ready。托盘创建失败时保留 macOS Dock 作为恢复入口；其他平台回退创建可见窗口。
- 托盘点击、macOS Dock `activate` 与 `second-instance` 继续调用 `restoreWindow` 创建/显示并聚焦窗口；启动竞态中的恢复请求通过 `restoreRequested` 延迟到窗口创建器就绪后可见启动；`window-all-closed` 不结束后台进程。托盘菜单在 macOS/Windows 提供可选的“登录时启动（后台）”开关（Windows 通过 `setLoginItemSettings` 传 `--background`，macOS 仅设置登录项并用启动时 `wasOpenedAtLogin` 推导后台模式，Linux 不显示该项目；异常时仅记录错误，不影响主流程），不强制开启。
- 退出前有启用日程或事件触发器时若无可用窗口，`confirmScheduledExit` fail-closed：发送 `cancel-quit` 并拒绝退出，不为了弹窗而新建窗口或绕过确认；桌面冒烟/无启用对象保持既有路径。

### P3：Automation API `manageSchedules`

- `AutomationApiSettings`/`AutomationApiView` 增加必填布尔 `manageSchedules`，默认 `false`；存储读取将旧 `automation-api.json` 缺少该字段的数据归一化为 `false`（不改变其他字段，不进入备份）。启用 `manageSchedules` 需 main 原生确认（false→true，即使 API 未启用）；关闭为降权无需确认但仍在 guarded binding 中校验，并通过运行时读取 storage state 立即撤销管理权限（保留立即运行）。确认文案展示前后能力边界与关闭即时撤权语义；自动化 API 与 token 仍不进入备份，旧 token 轮换/禁用语义不变。
- 管理端 create/update/resume/pause 对 session 目标校验真实模型会话（非 real/fake/缺失返回 409 `schedule_unavailable`）；list 过滤 command/script 与多项目组副本。管理请求在 body 读取后与 manager 串行变更前通过权限 guard 再次检查，关闭开关后慢 body/等待中请求同样立即撤权。
- 新增仅当 `enabled && manageSchedules` 可用的端点：`GET /v1/projects/:projectId/schedules`（安全摘要列表，过滤 command/script 且不返回 prompt）、`POST .../schedules`、`PATCH .../schedules/:scheduleId`、`POST .../schedules/:id/pause`、`POST .../schedules/:id/resume`、`DELETE .../schedules/:id`；管理能力未开启统一 403 `manage_schedules_disabled`。仅允许 session/new-session 提示词日程：create/patch 只接受这两种 target wish，action/list/delete 拒绝 command/script（403 `schedule_target_forbidden`）；固定命令/脚本、多项目组、事件触发器、项目配置与设置仍不可通过 API 管理。
- 管理请求复用 loopback/Origin/Bearer/限流/16 KiB body/408/Content-Type/安全响应头与脱敏错误边界；create 解析 JSON 对象（201），patch/actions/delete 使用精确 DTO，非法请求 400/415/413，项目/日程不存在 404，冲突/过期/达 maxRuns/group/pending/不可用会话 409，错误不包含 token、路径、堆栈、请求体或 prompt。PATCH 支持平铺 timing selector 或嵌套 `change`，可选 `expected` 用于乐观并发校验；create 可用 `target` 或顶层 `sessionId`，省略 target/sessionId 时按默认模型创建 new-session。
- 现有 run/health 端点、`source='api'` 语义、备份排除、token 加密/内存-only、Profile 生命周期启停保持兼容；关闭 API 或关闭 `manageSchedules` 后监听/权限立即按上述规则生效。

## 替代方案

- Agent 开放 command/script：会扩大模型可触发的本机固定动作面；第一阶段保持封闭，由 Renderer/guarded action 管理。
- 管理端点 DTO 与接口合同位于 `automation/api/automation-api-schedules.ts`，运行期资源绑定实现位于 `app/automation-api-schedules.ts`，避免 domain 依赖应用组合 `ProfileResources`。

- 为管理 API 新增独立 token/权限系统：增加配置与泄露面；复用单 token + main 原生确认的 `manageSchedules` 布尔开关。
- 先改打包结构或引入 CLI/云端：超出当前离线验收范围；先用 HTTP + curl。
- 后台启动失败时静默无入口：会导致不可恢复的无窗口进程；托盘失败回退可见窗口，无窗口退出确认 fail-closed。
- 启动后台即隐藏 Dock：macOS 丢失恢复入口；保留 Dock 并用托盘/Dock/second-instance 恢复。

## 后果与风险

- 正向：Agent 可安全暂停/恢复/立即运行 session/new-session 日程并看到安全摘要；Renderer 有统一 `/scheduled` 管理台、默认目标修正、快捷预设/3 次预览/未读入口；桌面支持无窗口后台运行与可控恢复；API 管理者通过默认关闭的原生确认开关显式授权后可用 REST 管理提示词日程，关闭即时撤权。
- 成本与风险：`manageSchedules` 打开后持有 token 的本机客户端可管理提示词日程（仍受项目/模型权限、目标可用性与限流约束）；旧持久化数据读取时归一化而非迁移写盘；无窗口退出确认在存在启用日程时会拒绝来自托盘的退出，需要先恢复窗口确认；后台模式下部分依赖窗口的能力（提示确认/渲染侧操作）需先打开窗口；登录启动为托盘菜单可选操作，不保证跨平台失败时自动重试。
- 不变量与锚点：Agent 工具永不暴露 command/script/prompt；所有 Agent 写操作必确认且漂移拒绝；API 管理能力仅在 `enabled && manageSchedules` 且已验证 Bearer/loopback/Origin/限流后可用；关闭即时撤权；备份仍排除 `automation-api.json` 与 token；无窗口确认 fail-closed；测试锚点 `apps/desktop/test/schedule-tools.test.ts`、`automation-api.test.ts`、`policy-confirmations.test.ts`、`packages/shared/test/schedule-tools-schema.test.ts`、`automation-api.test.ts`、`apps/renderer/test/browser/schedules-management.test.tsx`、`settings-automation-api.test.tsx`。

## 验证

- Shared：`packages/shared/test/schedule-tools-schema.test.ts`、`automation-api.test.ts`。
- Desktop：`apps/desktop/test/schedule-tools.test.ts`（含 pause/resume/run 确认与生命周期边界）、`policy-confirmations.test.ts`（暂停与管理开关确认文案）、`automation-api.test.ts`（默认关闭/原生确认边界、旧数据归一化、管理端点鉴权/校验/409/413/403/脱敏、关闭即时撤权、run 兼容、备份排除既有回归）。
- Renderer：`apps/renderer/test/browser/schedules-management.test.tsx`（预设/3 次预览/折叠高级选项/默认目标/管理台分区/项目选择/未读角标/侧栏入口）、`settings-automation-api.test.tsx`（管理开关与说明）、既有日程/设置回归。
- 门禁：`pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm test:storage`、`pnpm test:workbench`。
- 文档：[automation](../modules/automation.md)、[authorization](../architecture/authorization.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[storage-layout](../reference/storage-layout.md)、[permission-matrix](../reference/permission-matrix.md)、[development](../runbooks/development.md)、[ADR-0036](0036-local-automation-http-api.md)。
