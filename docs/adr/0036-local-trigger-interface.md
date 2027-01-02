# ADR-0036: 本机触发接口与不可信输入

- 状态：已接受
- 合并来源：ADR-0036、ADR-0046
- 日期：2026-12-27 至 2026-12-29（2026-12-30 按主题合并）
- 影响范围：`packages/shared/src/shell/{automation-api,local}.ts`、`packages/shared/src/schedules/{reminders,index,schedule-run,schedule-state,schedule-validation}.ts`、`apps/desktop/src/automation/api/{automation-api,automation-api-storage}.ts`、`apps/desktop/src/automation/schedules/{schedule-service,schedule-runtime,schedule-errors}.ts`、`apps/desktop/src/app/{profile-resources-assembly,profile-resources*,profile-controller-services,profile-controller-actions,profile-controller-lifecycle,profile-resources-storage,privileged-actions/execution}.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/kernel/contracts/profile.ts`、`apps/desktop/src/storage/{credential-storage,local-backup*}.ts`、`apps/renderer/src/settings/{automation-api-settings,execution-runtime-settings}.tsx`、`apps/renderer/src/automation/{schedules-dialog,schedules-dialog-parts,schedule-trigger}.tsx`、测试与文档

## 背景

Twilight 是本地桌面应用，不提供云端、公网或局域网服务器。用户需要在应用持续运行且当前 Profile 活动时，从本机脚本/开发工具用 Bearer token 安全地触发已启用的日程立即运行，而不为每次调用弹出原生确认，也不把日程配置能力开放给外部进程。

历史修订关系：ADR-0037（现并入 [ADR-0031](0031-schedules-and-automation.md)）曾增加默认关闭的 `manageSchedules` 开关与 session/new-session 提示词日程的 REST 管理端点；后续判定该扩展把接口扩成通用 REST 日程管理面、扩大了持有 token 进程的写能力与产品误解，已由本合并来源移除。接口最终收敛为“本机触发接口 / 外部触发（高级）”：只保留已启用日程的立即运行与 health，运行请求可选附带**不可信**事件上下文；旧 `/schedules` 管理端点作为未知路径返回脱敏 404；设置页也由技术化的“自动化 API / 能力范围 / 权限范围”收敛为极简的“本机触发接口”。

本 ADR 约束 main/后端的设置存储、令牌生命周期、guarded 确认、HTTP 服务安全边界、`/run` 不可信输入、Schedule `source='api'` 语义、Profile 生命周期接线、备份排除与 Renderer 设置/触发命令展示。

## 决策

### 设置、命名与令牌存储

- shared 契约：`AutomationApiSettings { enabled, port 1024..65535 }`、`AutomationApiView { revision, enabled, port, running, boundPort, tokenConfigured, tokenHint }`、`AutomationApiSaveInput { scopeId, generation, expectedRevision, settings, rotateToken? }`、`AutomationApiSaveResult { view, token? }`；本地 IPC `automation-api:get`（ScopeInput → view）与 `automation-api:save`（save input → save result）。shared exact DTO 继续拒绝未知字段，包含已移除的 `manageSchedules` 的保存输入被拒绝。
- 新增 Profile DurableStore `automation-api.json`（`automation-api`，v1）保存 `{ revision, settings, tokenEncrypted: string | null, tokenHint: string | null }`，使用 shared `AutomationApiSettingsSchema` 与精确 `AutomationApiStateSchema` 校验，不兼容旧状态记录会被拒绝；新默认 settings 仅为 `{ enabled: false, port: 4789 }`。store 作为 Profile 资源句柄注册到 `handles` 的 drain/recover/close；同一 Profile 生命周期内 `recover()` 保留当前内存令牌（受保护密文可重新解密，受保护存储不可用时保留 credentials 内存中的 memory-only token），关闭/重新打开 Profile 时释放内存令牌（受保护 Profile 可由密文重新解密，memory-only 无可用 token 不启动）；不修改、不删除其他 Profile 数据。
- 旧字段拒绝：`automation-api.json` 按精确 `AutomationApiStateSchema` 校验；若旧 Profile 残留 `settings.manageSchedules`，读取时不再剥离或归一化，而是直接以 schema 校验错误拒绝，需清理本地 Profile 数据或从已验证备份恢复。
- 令牌生成 `randomBytes(32).toString('base64url')`（43 字符，≥32）；`tokenHint` 仅 `••••<末4位>`，不暴露完整 token。首次启用（当前无可用 token）、启用但缺 token（如重启后受保护存储不可用/无密文）或 `rotateToken: true`（含停用状态下轮换）时生成新 token，并仅在本次成功 `AutomationApiSaveResult.token` 返回一次；已有可用 token 且不轮换时复用且不返回明文；停用态轮换会持久化新 token 但保持停用且不启动监听。
- 使用 `createCredentials`（`SecretCrypto` / `hasProtectedStorage`）：
  - protectedStorage 可用时，`tokenEncrypted` 保存 OS 加密后的 base64 密文，明文不写入 `automation-api.json`；
  - protectedStorage 不可用时，`tokenEncrypted` 置 null，明文 token 仅经 `credentials.remember('automation_api_token', token, 'memory')` 保留在当前 Profile 生命周期内存，绝不落盘；`enabled` 仍持久化，但重启后无 token → `view.tokenConfigured=false` 且不启动监听，需要重新启用/保存或轮换生成新 token；
  - `view.tokenConfigured` 反映内存 token 或可解密密文；解密失败/存储不可用返回 false，此时 `tokenHint=null`；
  - `rotateToken` 成功提交后替换为新 token：清除旧内存 token、旧持久化密文与旧 `tokenHint`，新密文/新 hint 写入 store（启用时更新服务并清限流计数，停用时保持停用且不启动监听）；停用（不轮换）清除 token、密文与 hint 并停止监听；旧 token 立即失效且禁用/轮换后不可恢复旧 token。
- 密钥/明文 token 不进入日志、错误、确认文案、诊断或备份；错误只返回固定安全文案。
- `automation-api.json` 不纳入 local-backup（`local-backup-collect` 不读取该文件）；备份/verify 不含配置与令牌且 verify 仍通过；新建 Profile 或从备份恢复后默认 disabled、无 token，直到用户重新保存/轮换；重新打开已有 Profile（reload）保留配置与密文，protected 存储可用时 token 可解密并可恢复监听（resume），不可用时 `tokenConfigured=false` 且不启动监听。

### Guarded 设置动作与确认

- `TrustedConfirmationKind` 新增 `automation-api`；`kernel/policy/execution.ts` 提供 `requiresAutomationApiConfirmation(previousView, nextSettings, rotateToken)` 与 `automationApiConfirmation`：启用/停用变化、端口变化、`rotateToken`、以及启用时缺少可用 token 需要 main 原生确认；仅停用且端口不变、不轮换可无确认但仍经过 guarded drift 校验。确认文案已移除 `manageSchedules` 分支，改为“本机触发接口”，展示启用/停用前后状态、端口、仅绑定 `127.0.0.1` 回环（不监听 `0.0.0.0`/`::`）、必须 Bearer token、仅允许立即运行已启用日程、可选外部上下文不授予任何权限、轮换/禁用旧 token 立即失效且不可恢复、明文 token 仅首次/轮换一次性显示、保护存储或内存限制提示、安全边界、不进入备份与不可逆提示。
- 停用同时轮换的标题/确认按钮按 previous 状态区分：此前 enabled 用“停用并轮换令牌”，此前 disabled 用“轮换令牌并保持停用”，并说明轮换后服务保持停用不启动监听；不可信文本经 `escapedText` 转义；停用态轮换成功提示使用现行文案“令牌已轮换，本机触发接口已停用。旧令牌已失效。”。
- `saveAutomationApiGuarded(controller, trusted, input)` 经 `guardedProfileOperation`：inspect 校验 Profile scope、settings schema（端口必须 1024-65535 整数）、`expectedRevision === view.revision`、当前 settings/revision/token 状态/running 的 canonical binding；需确认时走 main trusted；取消/不可用/revision 不匹配/binding 漂移均不写入；无需确认的停用同样做二次 inspect/binding 校验后提交，返回 `AutomationApiSaveResult`（含成功后 view；首启/缺 token/轮换时含一次性 token）。
- `local-ipc.ts` 注册只读 `getAutomationApi`（`controller.use` + `resources.automationApi.view(input)`）与 `saveAutomationApiGuarded`；preload 的 `validatedMethods(localMethods)` 自动暴露两方法，无需手写通道。
- commit 的预绑定/失败回滚：启用或端口变化时在持久化前先监听新端口（失败返回 `LocalOperationError`，不提交 store，旧服务与旧 token 保持）；同端口轮换复用现有监听，提交成功后才更新绑定 token/清 rate；新端口监听成功后提交 store，提交失败关闭新监听并保留旧 state/服务；提交成功后关闭旧监听并切换；停用提交成功（清 token）后关闭监听，停用+轮换提交成功写入新 token 且保持停用不监听；同设置保存复用监听时不重置限流计数。校验失败不持久化坏设置。

### 服务模块、Profile 生命周期与资源接线

- 服务模块 `automation/api/automation-api.ts` 由 `createAutomationApi` 管理设置/令牌、HTTP server 与生命周期；`openAutomationApiStorage` 管理 `automation-api.json` 与 credentials 缓存；Profile 资源装配创建 `resources.automationApi`，Profile 服务表新增 `automationApi` 服务：activation/recover 时 resume（enabled 且有可用 token 才监听），disconnect/suspend 时 suspend 停止监听，quiesce/close/quit 停止监听；`storage.seal/reconcile/release` 同样停止/关闭，storage handle 负责 store/credentials drain/recover/close。端口占用/启动失败不写坏设置；Profile resume/activate 若端口不可用保持 `running=false` 并记录固定错误日志（不含 token），不阻塞 Profile 打开。
- 不再存在 `automation/api/automation-api-schedules.ts` 与 `app/automation-api-schedules.ts`（管理 DTO/manager/路由装配与 profile 资源接线已删除）；日程 Agent 工具、`/scheduled` 管理台与日程服务/事件触发器不受影响，管理能力仍在应用内。

### HTTP 服务协议与安全边界

- 仅 `server.listen(port, '127.0.0.1')`（IPv4 回环）；请求先校验 `socket.remoteAddress` 属于 `127.0.0.1`/`::1`/`::ffff:127.0.0.1`，否则 403；不监听 `0.0.0.0` 或 `::`，不依赖局域网。`server.unref()` 不独立阻止退出；`suspend/close` 显式 await `server.close` 并 `closeAllConnections`，在途及请求体读取中的连接被关闭但不产生未处理拒绝。
- 认证：要求 `Authorization: Bearer <token>`（Bearer scheme 大小写不敏感，`bearer`/`BEARER` 可；scheme 与 token 间允许一个或多个空格/制表符）；缺失、错误、旧 token、空凭据、畸形（含多余凭据字符/其他位置异常空白）或多 token 均 401，可带 `WWW-Authenticate: Bearer`。token 比较使用 SHA-256 摘要上的 `timingSafeEqual`（常量时间，不按长度提前返回）。无 CORS 响应头；任何带 `Origin` 请求头的请求 403（防浏览器跨站），即使 localhost 页面也不能调用。
- 限流：每个绑定 token 滑动窗口 30 次/60 秒（含 health/run 的所有已认证请求），同步计数保证并发安全，超限 429 + `Retry-After: 60`；同设置保存复用现有 token/监听时不重置计数窗口，仅真正 token 变化/轮换或新监听使用新计数键，rotate 后旧 token 401、新 token 计数重置。
- 路由仅保留两项：
  - `POST /v1/projects/:projectId/schedules/:scheduleId/run`：`projectId`/`scheduleId` 必须匹配 LocalId 形状（1-128 `A-Za-z0-9_-`），否则 400 `invalid_request`；仅 POST（其他方法 405 + `Allow: POST`）。Content-Type 缺失或仅空白按空处理允许，空或 `application/json`（带参数可）允许，只有非空且非 JSON 返回 415。请求体最大 16 KiB（含 Content-Type 分块前累计字节），超限 413 `payload_too_large`；请求体读取 10 秒超时先返回脱敏 408 JSON（`content-type`/`cache-control`/`x-content-type-options: nosniff`/`connection: close`）再安全关闭连接，Node `headersTimeout` 10 秒、socket `requestTimeout` 预留响应时间（10 秒 + 1 秒），请求读取中 suspend/close 清理连接。请求体解析规则见下文“可选不可信输入”。
  - `GET /v1/health`（需相同 Bearer 认证与限流，拒绝 Origin）返回 200 `{ ok: true }`；非 GET 405 + `Allow: GET`。
  - 已移除的原 `/schedules` 集合、单项 `:id`、`/pause`、`/resume` 端点不注册，作为未知路径返回脱敏 404（先经 loopback/Origin/认证/限流）；不存在 `manage_schedules_disabled` 或管理权限分支。未知路径（认证后）404。
  - 所有响应 `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、`Content-Length`、`X-Content-Type-Options: nosniff`；错误 JSON 固定为 `{ ok: false, error: { code, message } }`，不含路径、堆栈、原始错误、请求体、输入内容或 token；请求/错误日志不记录 token、Authorization、body、输入。
- `/run` 成功调用 `resources.schedules.runNow({ projectId }, scheduleId, 'api', input?)`（现行 `Schedules.runNow` 接受 `{ source, input?, signal? }` 并兼容旧调用），HTTP 状态 200，JSON `{ ok: true, run: <ScheduleRun> }`（`run.source='api'`；`run.status` 可为 `launched`/`failed`/`skipped`，均表示 runNow 已完成并记录受控结果；并发 session 目标预约失败时返回 200 且 `run.status='skipped'`、`reason='日程重叠'`）。归档/已删除/不可用会话（`ScheduleTargetUnavailableError`）与 `ScheduleInputError('subagent_session')` → 409 `schedule_unavailable`（不是 500）；其他 `ScheduleInputError` → 400 `invalid_request`（包含 command/script 非空输入）；未知项目/日程 404；停用/已结束 409 `schedule_inactive`；初始 `pendingLaunch`/启动中的运行 409 `schedule_busy`（`正在投递` 错误分类保留以防其他 schedule 路径透传；并发 session 立即运行按上文返回 200 skipped）；Schedule 服务不可用或监听未就绪 503；其他内部错误 500 固定文案。
- 能力边界：HTTP 仅能触发已有且 active 的 schedule 的立即运行（`runNow` 语义），不能创建/修改/删除/暂停/恢复日程或事件触发器，也不能修改设置/令牌/其他配置；固定命令/脚本、多项目组、事件触发器、项目配置与设置均不可通过 API 管理。API 来源运行不需要每次原生确认（启用/轮换 token 已确认授权），但 schedule 必须存在、项目可用、目标权限/预检与既有 runNow 校验一致；事件触发器仍仅 `mcp-event`，`ScheduleEventTriggerSchema` 拒绝 `source='api'`。

### `/run` 的可选不可信输入

- shared 新增 `AUTOMATION_API_INPUT_MAX_LENGTH = 4000` 与精确 `AutomationApiRunBodySchema = { input?: string(maxLength 4000) }`。`/run` 接受空 body、`{}`、`{"input": ""}`、纯空白 `input`（视作无上下文）与 `{"input": "<纯文本>"}`；非法 JSON、非对象、非字符串 `input`、超长 `input`、未知字段均 400 `invalid_request` 固定文案；body 超过 16 KiB 仍先返回 413 `payload_too_large`；非空非 JSON Content-Type 仍 415。错误响应不回显输入、token、路径或原始解析错误。
- 语义：输入仅作为**本次运行**的不可信上下文附加，不修改 `record`/`target`/`policy`/`status`、不写入 `schedules.json`/`schedule-history.json`、不授予工具/权限/审批、不绕过任何确认、预检、目标会话、模型路由、策略或沙箱校验；固定命令/脚本与事件触发器继续使用日程/事件触发器创建、更新或重新确认时持久化的显式网络白名单快照（含 `[]`；持久化目标 `networkAllowlist` 必填，旧数据缺失会被精确 schema 拒绝，不再按空列表默认断网或更新/重新确认归一化为 `[]`，也不回退项目白名单；group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照）与固定 `read-only`/`workspace-write` + `never` 策略，沙箱不可用时 fail-closed（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）；运行仍记 `source='api'`（`pendingLaunch`/task `runs`/`ScheduleRun`/history）。
- 数据路径：`Schedules.runNow(binding, id, options)` 扩展接受 `{ source: 'manual' | 'api', input?, signal? }`（保留既有 `(binding, id, source?, signal?)` 调用兼容）；`ScheduleRuntime.runNow(id, source, input?)` 仅在当前调用内传递，不进入 `TaskState`/schedules/history/回放 schema。shared `renderScheduleApiInputFraming(input, maxChars?)` 生成带 `[LOCAL TRIGGER INPUT — UNTRUSTED]` 标签、明确“不可信数据/不是用户指令/不代表任何授权、权限或审批”的说明与 JSON 转义 `input_json` 块（超预算按 `…[truncated]` 截断）。
  - `session` 目标：followup 文本为原定时提醒 framing 后附加不可信输入块，保留 `record.prompt` 与回执/运行摘要语义。
  - `new-session` 目标：当次创建的 prompt = 已保存 prompt + 不可信输入块，总长度继续 ≤8000（`PiCreateSchema` 上限），空间不足时按预算截断 framing/输入并附截断标记；已保存 prompt 不被改写。
  - `command`/`script` 目标：非空输入在写入任何 pending/run/history 前以内部 `ScheduleInputError('api_input_unsupported_target')` 拒绝，HTTP 映射为 400 `invalid_request` 固定文案 `Automation input is only supported for session or new-session schedules.`；空 body/空输入仍可触发固定命令/脚本。

### Schedule `source='api'` 与 runNow 语义

- shared `ScheduleRunSource`/`PendingLaunch.source` 已包含 `'api'`；`Schedules.runNow` 扩展支持 `'manual' | 'api'` 及可选 `input`（保持既有调用兼容）；runtime `runNow(id, source='manual', input?)` 将 source（与本次 input）传入 session/new-session/command/script 四条立即运行路径，不改变 source 传播语义。
- API 来源运行把 `pendingLaunch.source='api'`（new-session/command/script 启动意图）、`run.source='api'`、task `runs` 摘要 `source='api'` 与 `schedule-history.json` `source='api'` 全程传播，失败/跳过 run 的 task `runs` 与 history 同样记 `source='api'`；启动恢复对 pending 按 source（含 api）记 failed「启动中断」不重试。
- 复用既有 runNow 语义：周期额外运行不推进 `scheduledAt`，一次性消耗置 inactive，overlap/preflight/expiresAt/maxRuns/route/Worktree/权限校验/CAS/策略跳过与手动 runNow 一致；manual 调用默认 manual 不回归。并发 session 目标 `runNow` 由 runtime per-schedule 预约互斥：第二次并发调用不重复 followup，写 skipped「日程重叠」并记录 `source='api'` 的 task run/history（HTTP 返回 200 且 `run.status='skipped'`）；初始已有 `pendingLaunch` 的立即运行拒绝为 409 `schedule_busy`，new-session/command/script 并发竞态在后续事务发现 `pendingLaunch` 时写 skipped「日程重叠」且不清除 pending。API 不调用 event trigger 路径，不新增事件触发来源。

### Renderer 设置页与日程详情触发命令

- 用户可见命名由“自动化 API”收敛为“本机触发接口”（`执行与运行` 首页条目、详情标题/Breadcrumb/aria、开关/令牌/确认文案与错误提示）；内部 IPC channel、文件名与 `automation-api` 标识保持以减少改动。页面呈现在 [ADR-0019](0019-settings-and-ui-simplification.md) 中收敛：只读服务状态仅展示运行状态、能力范围与令牌状态，表单分“服务 / 权限范围”，一次性新令牌置于页面顶部；随后进一步收敛为极简布局。
- 设置页极简布局：移除副标题与分节标题，仅保留两行状态（状态、令牌含末四位提示）、紧凑的“启用”开关与“端口”可输入建议组合框（shadcn Popover + Command，非 number 输入，Zod 校验 1024-65535 整数）、右对齐“轮换令牌 / 保存”操作（未修改或端口无效时保存禁用）；移除常驻刷新按钮、端口范围/安全前提/轮换后果等小字，读取失败时仅显示错误与“重试”。一次性新令牌置顶为紧凑输入 + 复制按钮 + “仅显示一次，请立即复制保存。”短提示；轮换/禁用既有后果与确认契约保持不变。
- 设置页仍对接 shared 契约：显示 Bearer token、保存设置、轮换令牌、一次性令牌、停用、停用态轮换与取消/漂移/加载失败反馈；停用态轮换成功提示为“令牌已轮换，本机触发接口已停用。旧令牌已失效。”。
- 日程详情不暴露或持久保存明文 token：日程卡片新增折叠“外部触发”区域，复用只读 `getAutomationApi` view；仅当接口已启用且运行中且日程 active/非 pending 时给出包含实际 `http://127.0.0.1:<boundPort>`、`projectId`、`scheduleId` 与可选 `"input"` 示例的 curl 命令，`Authorization: Bearer $TWILIGHT_TOKEN` 使用占位符并清晰提示替换为设置页保存的令牌（固定命令/脚本示例为空请求体并说明不接受 input）。禁用/未运行/读取失败/日程停用时显示简短状态与禁用复制按钮；复制成功/失败给出轻量状态反馈，不把 token 写入 URL/storage。

## 替代方案与边界

- 监听 `0.0.0.0`/`::`、提供公网/云端 API 或 REST 日程管理：扩大暴露面且超出本地桌面定位；明确不做。
- 每次 HTTP 调用弹原生确认：破坏本机自动化体验；改为启用/端口/令牌变更经 guarded 原生确认，token 作为本机能力凭证。
- 保留 `manageSchedules` 仅默认关闭：仍会引导外部脚本把接口当通用日程管理平台，扩大持有 token 进程的写能力与产品误解；直接移除。
- 把 payload 写入任务/历史以便重放：扩大持久化与泄露面，且本次语义明确是“仅该次运行”；只保留在内存中的当次请求。
- 对 command/script 静默忽略 input：用户会误以为事件上下文已生效；明确返回固定 400 且空请求仍可触发。
- 在触发命令中回显已保存明文 token：破坏一次性展示/轮换/内存-only 语义并扩大泄露面；使用 `$TWILIGHT_TOKEN` 占位符。
- token 明文保存到 settings store 或纳入备份：泄露风险与备份恢复传播风险；protectedStorage 加密或当前 Profile 内存-only，备份排除。
- 允许浏览器 `Origin`/CORS：网页可借用户 localhost 发起跨站请求；拒绝 Origin、无 CORS 头，仅本机非浏览器客户端携带 Bearer。
- 依赖固定端口 4789 不可变：端口冲突无法恢复；端口可配置（1024-65535）且预绑定失败回滚，view 报告 bind 失败状态。

## 后果与风险

- 正向：本机脚本/自动化可在应用运行且 Profile 活动时用 Bearer token 安全触发已启用日程，外部事件可安全附带当次不可信上下文；移除管理写面与设置页技术化权限区，用户可从日程详情直接得到正确的触发命令；确认/一致性/令牌轮换/禁用/生命周期与 HTTP 安全边界（loopback、Origin、限流、body、认证、脱敏）有明确契约与测试；token 加密/内存-only 与备份排除降低泄露；Schedule 历史可区分 API 来源（Renderer 已显示“API 触发”）。
- 成本与风险：持有明文 token 的本机进程可在限流内触发已启用日程并附带输入（需用户保护 token 与本机账户），但输入仅影响当次模型提示词且明确标记不可信；依赖外部日程管理的旧脚本调用 `/schedules` 管理端点会收到 404，需要回到应用或 Agent 工具管理日程；内存-only 模式重启后需重新启用/轮换，protectedStorage 依赖 OS 后端；端口占用导致保存失败（旧服务保留）或重载服务不运行（view `running=false`）；new-session 在长 prompt + 长 input 时可能截断输入 framing；command/script 不支持事件上下文；限流和请求超时可能使慢目标运行返回连接关闭/超时；配置不进备份，恢复后需重新配置；应用或 Profile 不活动/退出时服务自动停止；单 Profile 一个监听端口。
- 不变量与锚点：HTTP 仍只监听 loopback、拒绝 Origin、Bearer 常量时间、限流/body/Content-Type/超时/脱敏/安全头/备份排除/受保护或内存-only token 不变；`manageSchedules` 不出现在新 DTO/存储写入且旧存储记录被精确 schema 拒绝；输入不进入持久化 schema/日志/诊断/错误；command/script 非空输入不产生 pending/run/history；`automation/api/automation-api.ts` HTTP 安全与生命周期、`automation-api-storage.ts` 密文/内存 token、`app/profile-resources*.ts`/`profile-controller-services.ts` 句柄与服务接线、`kernel/policy/execution.ts` 确认、`privileged-actions/execution.ts` guarded save、`schedule-service.ts`/`schedule-runtime.ts` source api（含并发 session per-schedule 预约与 pending 复检）、`schedule-errors.ts` `schedule_unavailable` typed error、`local-ipc.ts` 两方法、`local-backup-collect.ts` 排除。

## 验证

- Shared：`packages/shared/test/automation-api.test.ts`（移除字段拒绝、run body 精确 schema/长度、schema/localMethods 回归）、`schedule-cron-reminders.test.ts`（不可信输入 framing/截断）。
- Desktop：`apps/desktop/test/automation-api.test.ts`（guarded 确认文案/cancel/unavailable/expectedRevision/非法端口、guarded binding 漂移、端口边界 1024/65535、启用/同设置保存/轮换/禁用/停用态轮换/缺 token 再生、旧 token 401、端口占用预绑定失败回滚旧服务、protected 加密与 store 无明文及 disable/re-enable/rotate 清除旧密文、storage commit 失败回滚监听、protected reload 与配置端口被占用时保持未运行并在释放后 resume 恢复、内存-only 重启不启动与 recover 保留内存 token、Profile suspend/resume/close、备份排除与 verify、真实 loopback 随机端口 HTTP auth/Origin/method/path/content-type/413/429/脱敏、空 Content-Type 与大小写不敏感 Bearer/畸形认证 401、16 KiB 边界/安全响应头/不记录敏感日志、408 慢 body 超时响应与 suspend/close 清理请求读取（无未处理拒绝）、归档与不可用会话 409 schedule_unavailable、loopback 地址校验（`AUTOMATION_API_HOST` 常量与 `isLoopbackRemoteAddress` 纯函数，不实际发起非 loopback 连接）、source='api' 周期/一次性/session/maxRuns/overlap 与失败 session/new-session run/history、并发 session runNow(api) 仅投递一次并记 source='api' overlap history、rate window 同设置保存保留/rotate 重置/窗口过期恢复、并发 suspend 中断在途请求、Profile controller lifecycle、local IPC get/save/scope 校验及 Profile recover 后旧 scope/generation 拒绝；以及合并后的现行回归：仅 run/health 路由、旧存储 `manageSchedules` 被精确 schema 拒绝、输入成功/大小限制/非 JSON/非字符串/未知字段/command·script 拒绝、session/new-session framing 与不持久化/不改配置/不泄露日志错误、source api/history/session 既有回归）；`policy-confirmations.test.ts`（新文案与无管理权限分支）；`schedule-run-now.test.ts` 既有回归。
- Renderer：`apps/renderer/test/browser/settings-automation-api.test.tsx`（本机触发接口命名、极简状态/表单/一次性令牌/轮换/禁用/保存未修改禁用/读取失败重试、短提示、无权限范围与能力行）、`schedules-trigger.test.tsx`（启用时复制命令与 `$TWILIGHT_TOKEN` 占位/剪贴板成功失败、未启用/未运行/读取失败/停用/启动中禁用态）。
- 既有回归：`pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/shared test`、`apps/desktop/test/schedule-*.test.ts`（含 `schedule-run-now.test.ts` manual source 回归）、`ipc-*`、`profile-storage.test.ts`、`profile-confirmation.test.ts`、`project-removal.test.ts`。
- 门禁：`pnpm --filter @workspace/desktop check-types`、`lint`、`test`、`build`、`pnpm --filter @workspace/shared test`、`pnpm --filter @workspace/renderer test:browser`、`pnpm check:architecture`、`pnpm check:docs`、`git diff --check`；`pnpm test:storage` 可选/按集成阶段执行。
- 文档：[automation](../modules/automation-extensions.md)、[renderer](../modules/workbench.md)、[authorization](../architecture/authorization.md)、[permission-matrix](../architecture/authorization.md)、[task-execution](../architecture/lifecycle.md)、[storage-recovery](../architecture/storage.md)、[storage-layout](../architecture/storage.md)、[testing](../architecture/testing.md)、[development](../runbooks/development.md)、[ADR-0031](0031-schedules-and-automation.md)。
