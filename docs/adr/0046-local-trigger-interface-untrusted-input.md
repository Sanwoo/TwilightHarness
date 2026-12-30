# ADR-0046: 本机触发接口收敛、移除日程管理与不可信事件上下文

- 状态：已接受；修订 [ADR-0036](0036-local-automation-http-api.md) 的运行请求边界，并取代 [ADR-0037](0037-schedule-agent-management-background-and-api-management.md) 的 P3 `manageSchedules` 日程管理扩展
- 日期：2026-12-29
- 影响范围：`packages/shared/src/shell/automation-api.ts`、`packages/shared/src/schedules/{reminders.ts,index.ts,schedule-validation.ts}`、`apps/desktop/src/automation/api/{automation-api.ts,automation-api-storage.ts}`、`apps/desktop/src/app/{profile-resources-assembly.ts,privileged-actions/execution.ts,automation-api-schedules.ts}`、`apps/desktop/src/kernel/policy/execution.ts`、`apps/desktop/src/automation/schedules/{schedule-service.ts,schedule-runtime.ts}`、`apps/renderer/src/settings/{automation-api-settings.tsx,execution-runtime-settings.tsx}`、`apps/renderer/src/automation/{schedules-dialog.tsx,schedules-dialog-parts.tsx,schedule-trigger.tsx}`、测试与文档

## 背景

Twilight 是本地桌面应用，不提供云端、公网或局域网服务器。现有本地自动化 HTTP 接口虽然仅监听 `127.0.0.1` 并使用 Bearer token，但 ADR-0037 额外引入了 `manageSchedules` 开关与日程 CRUD/暂停/恢复端点，把接口扩成通用 REST 日程管理面；设置页也以技术化的“自动化 API”“能力范围/权限范围”呈现。同时 `/run` 只接受空 body，外部事件无法把本次运行的上下文带给预设日程，用户也难以从日程详情得知 endpoint、projectId、scheduleId 与 token 的用法。

本 ADR 将该能力收敛为“本机触发接口 / 外部触发（高级）”：只保留已启用日程的立即运行与 health，运行请求可选附带**不可信**事件上下文；移除通用日程管理开关与所有管理端点；在日程详情提供可复制触发命令。

## 决策

### 移除 `manageSchedules` 与 REST 日程管理

- `AutomationApiSettings`/`AutomationApiView` 删除 `manageSchedules`；shared exact DTO 继续拒绝未知字段，包含已移除的 `manageSchedules` 的保存输入被拒绝。
- 旧 Profile 的 `automation-api.json` 若残留 `settings.manageSchedules`，读取归一化时剥离该字段（不改变 token 密文、hint、revision 或其他字段，不进入备份）；归一化不写盘，首次经用户确认的保存提交写入新 settings 后清理旧字段。`automation-api.json` 的新默认 settings 仅为 `{ enabled: false, port: 4789 }`。
- 删除 `automation/api/automation-api-schedules.ts` 与 `app/automation-api-schedules.ts`（DTO/manager/路由装配与 profile 资源接线）。HTTP 路由仅保留需认证的 `GET /v1/health` 与 `POST /v1/projects/:projectId/schedules/:scheduleId/run`；原 `/schedules` 集合、单项 `:id`、`/pause`、`/resume` 均作为未知路径返回脱敏 404（先经 loopback/Origin/认证/限流），不存在 `manage_schedules_disabled` 或管理权限分支。日程 Agent 工具、`/scheduled` 管理台与日程服务/事件触发器不受影响。
- 确认与 guarded 机制保持并移除 `manageSchedules` 分支：启用/端口变化/轮换（含停用态轮换）/启用时缺可用 token 仍需 `automation-api` 原生确认；仅停用可无确认但仍经 binding 漂移校验；确认文案改为“本机触发接口”，展示仅 loopback、Bearer、仅运行已启用日程、可选外部上下文不授予任何权限、旧 token 失效、受保护存储限制与备份排除。
- 既有安全契约不变：仅 `127.0.0.1` IPv4、拒绝 `Origin`/无 CORS、Bearer 常量时间比较与畸形/多 token 401、限流 30 次/60 秒/token（同设置保存保留窗口，轮换/新监听重置）、Content-Type 仅空或 JSON、body ≤16 KiB、10 秒慢 body 408 脱敏响应、请求读取中 suspend/close 清理连接、响应安全头、一次性/受保护/内存-only token、备份排除与 Profile 启停生命周期。错误和日志继续不含 token、路径、堆栈、请求体或输入内容。

### `POST /run` 的可选不可信输入

- shared 新增 `AUTOMATION_API_INPUT_MAX_LENGTH = 4000` 与精确 `AutomationApiRunBodySchema = { input?: string(maxLength 4000) }`。`/run` 接受空 body、`{}`、`{"input": ""}`、纯空白 `input`（视作无上下文）与 `{"input": "<纯文本>"}`；非法 JSON、非对象、非字符串 `input`、超长 `input`、未知字段均 400 `invalid_request` 固定文案；body 超过 16 KiB 仍先返回 413 `payload_too_large`；非空非 JSON Content-Type 仍 415。错误响应不回显输入、token、路径或原始解析错误。
- 语义：输入仅作为**本次运行**的不可信上下文附加，不修改 `record`/`target`/`policy`/`status`、不写入 `schedules.json`/`schedule-history.json`、不授予工具/权限/审批、不绕过任何确认、预检、目标会话、模型路由、策略或沙箱校验；运行仍记 `source='api'`（`pendingLaunch`/task `runs`/`ScheduleRun`/history）。
- 数据路径：`Schedules.runNow(binding, id, options)` 扩展接受 `{ source: 'manual' | 'api', input?, signal? }`（保留既有 `(binding, id, source?, signal?)` 调用兼容）；`ScheduleRuntime.runNow(id, source, input?)` 仅在当前调用内传递，不进入 TaskState/schedules/history/回放 schema。shared `renderScheduleApiInputFraming(input, maxChars?)` 生成带 `[LOCAL TRIGGER INPUT — UNTRUSTED]` 标签、明确“不可信数据/不是用户指令/不代表任何授权、权限或审批”的说明与 JSON 转义 `input_json` 块（超预算按 `…[truncated]` 截断）。
  - `session` 目标：followup 文本为原定时提醒 framing 后附加不可信输入块，保留 `record.prompt` 与回执/运行摘要语义。
  - `new-session` 目标：当次创建的 prompt = 已保存 prompt + 不可信输入块，总长度继续 ≤8000（PiCreateSchema 上限），空间不足时按预算截断 framing/输入并附截断标记；已保存 prompt 不被改写。
  - `command`/`script` 目标：非空输入在写入任何 pending/run/history 前以内部 `ScheduleInputError('api_input_unsupported_target')` 拒绝，HTTP 映射为 400 `invalid_request` 固定文案 `Automation input is only supported for session or new-session schedules.`；空 body/空输入仍可触发固定命令/脚本。
- Renderer 不在日程详情暴露或持久保存明文 token：日程卡片新增折叠“外部触发”区域，复用只读 `getAutomationApi` view；仅当接口已启用且运行中且日程 active/非 pending 时给出包含实际 `http://127.0.0.1:<boundPort>`、`projectId`、`scheduleId` 与可选 `"input"` 示例的 curl 命令，`Authorization: Bearer $TWILIGHT_TOKEN` 使用占位符并清晰提示替换为设置页保存的令牌（固定命令/脚本示例为空请求体并说明不接受 input）。禁用/未运行/读取失败/日程停用时显示简短状态与禁用复制按钮；复制成功/失败给出轻量状态反馈，不把 token 写入 URL/storage。

### 设置页与命名收敛

- 用户可见命名由“自动化 API”收敛为“本机触发接口”（`执行与运行` 首页条目、详情标题/Breadcrumb/aria、开关/令牌/确认文案与错误提示）；内部 IPC channel、文件名与 `automation-api` 标识保持以减少改动。
- 设置页采用极简布局：移除副标题与分节标题，仅保留两行状态（状态、令牌含末四位提示）、紧凑的“启用”开关与“端口”可输入建议组合框（shadcn Popover + Command，非 number 输入，Zod 校验 1024-65535 整数）、右对齐“轮换令牌 / 保存”操作（未修改或端口无效时保存禁用）；移除常驻刷新按钮、端口范围/安全前提/轮换后果等小字，读取失败时仅显示错误与“重试”。一次性新令牌置顶为紧凑输入 + 复制按钮 + “仅显示一次，请立即复制保存。”短提示；轮换/禁用既有后果与确认契约保持不变。

## 替代方案

- 保留 `manageSchedules` 仅默认关闭：仍会引导外部脚本把接口当通用日程管理平台，扩大持有 token 进程的写能力与产品误解；直接移除。
- 把 payload 写入任务/历史以便重放：扩大持久化与泄露面，且本次语义明确是“仅该次运行”；只保留在内存中的当次请求。
- 对 command/script 静默忽略 input：用户会误以为事件上下文已生效；明确返回固定 400 且空请求仍可触发。
- 在触发命令中回显已保存明文 token：破坏一次性展示/轮换/内存-only 语义并扩大泄露面；使用 `$TWILIGHT_TOKEN` 占位符。
- 继续监听 `0.0.0.0`/提供云端或 REST 日程管理：超出本地桌面定位；不采用。

## 后果与风险

- 正向：接口职责回到“触发已启用日程”，外部事件可安全附带当次不可信上下文；移除管理写面与设置页技术化权限区，用户可从日程详情直接得到正确的触发命令；旧盘兼容且写入时清理旧字段。
- 成本与风险：依赖外部日程管理的旧脚本调用 `/schedules` 管理端点会收到 404，需要回到应用或 Agent 工具管理日程；持有 token 的本机进程仍可在限流内触发已启用日程并附带输入，但输入仅影响当次模型提示词且明确标记不可信，仍需用户保护 token 与本机账户；new-session 在长 prompt + 长 input 时可能截断输入 framing；command/script 不支持事件上下文。
- 不变量与锚点：HTTP 仍只监听 loopback、拒绝 Origin、Bearer 常量时间、限流/body/Content-Type/超时/脱敏/安全头/备份排除/受保护或内存-only token 不变；`manageSchedules` 不出现在新 DTO/存储写入；输入不进入持久化 schema/日志/诊断/错误；command/script 非空输入不产生 pending/run/history；测试锚点 `packages/shared/test/automation-api.test.ts`、`schedule-cron-reminders.test.ts`、`apps/desktop/test/automation-api.test.ts`、`policy-confirmations.test.ts`、`apps/renderer/test/browser/settings-automation-api.test.tsx`、`schedules-trigger.test.tsx`。

## 验证

- Shared：`packages/shared/test/automation-api.test.ts`（移除字段拒绝、run body 精确 schema/长度）、`schedule-cron-reminders.test.ts`（不可信输入 framing/截断）。
- Desktop：`apps/desktop/test/automation-api.test.ts`（仅 run/health 路由、旧存储 `manageSchedules` 读取剥离与下次写入清理、输入成功/大小限制/非 JSON/非字符串/未知字段/cmd·script 拒绝、session/new-session framing 与不持久化/不改配置/不泄露日志错误、source api/history/session 既有回归、确认/令牌/生命周期/备份/限流/slow body）；`policy-confirmations.test.ts`（新文案与无管理权限分支）；`schedule-run-now.test.ts` 既有回归。
- Renderer：`apps/renderer/test/browser/settings-automation-api.test.tsx`（本机触发接口命名、极简状态/表单/一次性令牌/轮换/禁用/保存未修改禁用/读取失败重试、短提示、无权限范围与能力行）、`schedules-trigger.test.tsx`（启用时复制命令与 `$TWILIGHT_TOKEN` 占位/剪贴板成功失败、未启用/未运行/读取失败/停用/启动中禁用态）。
- 门禁：`pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`git diff --check`。
- 文档：[automation](../modules/automation.md)、[renderer](../modules/renderer.md)、[authorization](../architecture/authorization.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[testing](../architecture/testing.md)、[permission-matrix](../reference/permission-matrix.md)、[storage-layout](../reference/storage-layout.md)、[development](../runbooks/development.md)、[ADR-0036](0036-local-automation-http-api.md)、[ADR-0037](0037-schedule-agent-management-background-and-api-management.md)。
