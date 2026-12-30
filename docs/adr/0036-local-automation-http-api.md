# ADR-0036: 本地自动化 HTTP 触发 API（loopback + Bearer token）

- 状态：已接受
- 日期：2026-12-27
- 影响范围：`packages/shared/src/shell/automation-api.ts`、`packages/shared/src/shell/local.ts`、`packages/shared/src/schedules/schedule-run.ts`、`schedule-state.ts`、`apps/desktop/src/automation/api/*`、`apps/desktop/src/automation/schedules/schedule-service.ts`、`schedule-runtime.ts`、`schedule-errors.ts`、`apps/desktop/src/app/profile-resources*.ts`、`profile-controller-services.ts`、`profile-controller-actions.ts`、`profile-controller-lifecycle.ts`、`profile-resources-storage.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/desktop/src/app/privileged-actions/execution.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/kernel/contracts/profile.ts`、`apps/desktop/src/storage/credential-storage.ts`、`apps/desktop/src/storage/local-backup*`、`apps/renderer/src/settings/automation-api-settings.tsx`、测试与文档

> 后续修订：ADR-0037 曾增加默认关闭的 `manageSchedules` 开关与 session/new-session 提示词日程管理端点；该扩展已由 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 取代并移除（仅保留 run/health、可选不可信 input 与日程详情触发命令），本 ADR 的 loopback/Bearer/token/备份/生命周期安全边界继续有效。

## 背景

用户需要在应用持续运行且当前 Profile 活动时，从本机脚本/开发工具安全地触发已启用的日程立即运行，而不为每次调用弹出原生确认，也不把日程配置能力开放给外部进程。Renderer 已按 shared 契约实现“本地自动化 API”设置页（`apps/renderer/src/settings/automation-api-settings.tsx` 与 `apps/renderer/test/browser/settings-automation-api.test.tsx`，显示 Bearer token、保存设置、轮换令牌、一次性令牌、停用、停用态轮换与取消/漂移/加载失败反馈；停用态轮换成功提示已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 修订为现行文案“令牌已轮换，本机触发接口已停用。旧令牌已失效。”）。页面呈现在 [ADR-0022](0022-execution-settings-secondary-pages.md) 中收敛：只读服务状态仅展示运行状态、能力范围与令牌状态，表单分“服务 / 权限范围”，一次性新令牌置于页面顶部（`能力范围`/`权限范围` 与旧设置页展示已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 修订/移除，现行页面见 ADR-0046）；不改变本 ADR 的契约。

本 ADR 约束 main/后端的设置存储、令牌生命周期、guarded 确认、HTTP 服务安全边界、Schedule `source='api'` 语义、Profile 生命周期接线与备份排除；shared 契约与 Renderer 设置页按本阶段契约对接。

## 决策

### 设置与令牌存储

- shared 契约：`AutomationApiSettings { enabled, port 1024..65535, manageSchedules }`（`manageSchedules` 默认 false，见 ADR-0037）、`AutomationApiView { revision, enabled, port, manageSchedules, running, boundPort, tokenConfigured, tokenHint }`、`AutomationApiSaveInput { scopeId, generation, expectedRevision, settings, rotateToken? }`、`AutomationApiSaveResult { view, token? }`；本地 IPC `automation-api:get`（ScopeInput → view）与 `automation-api:save`（save input → save result）。（`manageSchedules` 字段已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除，现行契约不含该字段。）
- 新增 Profile DurableStore `automation-api.json`（`automation-api`，v1）保存 `{ revision, settings, tokenEncrypted: string|null, tokenHint: string|null }`，使用 shared `AutomationApiSettingsSchema` 与 exact schema 校验；默认 `{ enabled: false, port: 4789, manageSchedules: false }`（默认 `manageSchedules` 已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除，旧盘残留字段读取剥离、首次确认写入清理）。store 作为 Profile 资源句柄注册到 `handles` 的 drain/recover/close；同一 Profile 生命周期内 `recover()` 保留当前内存令牌（受保护密文可重新解密，受保护存储不可用时保留 credentials 内存中的 memory-only token），关闭/重新打开 Profile 时释放内存令牌（受保护 Profile 可由密文重新解密，memory-only 无可用 token 不启动）；不修改、不删除其他 Profile 数据。
- 令牌生成 `randomBytes(32).toString('base64url')`（43 字符，≥32）；`tokenHint` 仅 `••••<末4位>`，不暴露完整 token。首次启用（当前无可用 token）、启用但缺 token（如重启后受保护存储不可用/无密文）或 `rotateToken: true`（含停用状态下轮换）时生成新 token，并仅在本次成功 `AutomationApiSaveResult.token` 返回一次；已有可用 token 且不轮换时复用且不返回明文；停用态轮换会持久化新 token 但保持停用且不启动监听。
- 使用 `createCredentials`（`SecretCrypto` / `hasProtectedStorage`）：
  - protectedStorage 可用时，`tokenEncrypted` 保存 OS 加密后的 base64 密文，明文不写入 `automation-api.json`；
  - protectedStorage 不可用时，`tokenEncrypted` 置 null，明文 token 仅经 `credentials.remember('automation_api_token', token, 'memory')` 保留在当前 Profile 生命周期内存，绝不落盘；`enabled` 仍持久化，但重启后无 token → `view.tokenConfigured=false` 且不启动监听，需要重新启用/保存或轮换生成新 token；
  - `view.tokenConfigured` 反映内存 token 或可解密密文；解密失败/存储不可用返回 false，此时 `tokenHint=null`；
  - `rotateToken` 成功提交后替换为新 token：清除旧内存 token、旧持久化密文与旧 `tokenHint`，新密文/新 hint 写入 store（启用时更新服务并清限流计数，停用时保持停用且不启动监听）；停用（不轮换）清除 token、密文与 hint 并停止监听；旧 token 立即失效且禁用/轮换后不可恢复旧 token。
- 密钥/明文 token 不进入日志、错误、确认文案、诊断或备份；错误只返回固定安全文案。
- `automation-api.json` 不纳入 local-backup（`local-backup-collect` 不读取该文件）；备份/verify 不含配置与令牌且 verify 仍通过；新建 Profile 或从备份恢复后默认 disabled、无 token，直到用户重新保存/轮换；重新打开已有 Profile（reload）保留配置与密文，protected 存储可用时 token 可解密并可恢复监听（resume），不可用时 `tokenConfigured=false` 且不启动监听。

### Guarded 设置动作与确认

- `TrustedConfirmationKind` 新增 `automation-api`；`kernel/policy/execution.ts` 提供 `requiresAutomationApiConfirmation(previousView, nextSettings, rotateToken)` 与 `automationApiConfirmation`：启用/停用变化、端口变化、`rotateToken`、以及启用时缺少可用 token 需要 main 原生确认；仅停用且端口不变、不轮换可无确认但仍经过 guarded drift 校验。确认文案展示启用/停用前后状态、端口、仅绑定 `127.0.0.1` 回环（不监听 `0.0.0.0`/`::`）、必须 Bearer token、默认 `manageSchedules=false` 仅允许立即运行已启用日程（不能创建/修改/删除日程或事件触发器）；开启 `manageSchedules` 需原生确认并展示受限管理能力边界（见 ADR-0037）（`manageSchedules` 确认分支与能力边界已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除/修订，现行确认仅保留启用/端口/轮换/缺 token 边界）、轮换/禁用旧 token 立即失效且不可恢复、明文 token 仅首次/轮换一次性显示、保护存储或内存限制提示、安全边界、不进入备份与不可逆提示；停用同时轮换的标题/确认按钮按 previous 状态区分：此前 enabled 用“停用并轮换令牌”，此前 disabled 用“轮换令牌并保持停用”，并说明轮换后服务保持停用不启动监听；不可信文本经 `escapedText` 转义。
- `saveAutomationApiGuarded(controller, trusted, input)` 经 `guardedProfileOperation`：inspect 校验 Profile scope、settings schema（端口必须 1024-65535 整数）、`expectedRevision === view.revision`、当前 settings/revision/token 状态/running 的 canonical binding；需确认时走 main trusted；取消/不可用/revision 不匹配/binding 漂移均不写入；无需确认的停用同样做二次 inspect/binding 校验后提交，返回 `AutomationApiSaveResult`（含成功后 view；首启/缺 token/轮换时含一次性 token）。
- `local-ipc.ts` 注册只读 `getAutomationApi`（`controller.use` + `resources.automationApi.view(input)`）与 `saveAutomationApiGuarded`；preload 的 `validatedMethods(localMethods)` 自动暴露两方法，无需手写通道。
- commit 的预绑定/失败回滚：启用或端口变化时在持久化前先监听新端口（失败返回 `LocalOperationError`，不提交 store，旧服务与旧 token 保持）；同端口轮换复用现有监听，提交成功后才更新绑定 token/清 rate；新端口监听成功后提交 store，提交失败关闭新监听并保留旧 state/服务；提交成功后关闭旧监听并切换；停用提交成功（清 token）后关闭监听，停用+轮换提交成功写入新 token 且保持停用不监听；同设置保存复用监听时不重置限流计数。校验失败不持久化坏设置。

### HTTP 服务协议与安全边界

- 服务模块 `automation/api/automation-api.ts` 由 `createAutomationApi` 管理设置/令牌、HTTP server 与生命周期；`openAutomationApiStorage` 管理 `automation-api.json` 与 credentials 缓存；Profile 资源装配创建 `resources.automationApi`，Profile 服务表新增 `automationApi` 服务：activation/recover 时 resume（enabled 且有可用 token 才监听），disconnect/suspend 时 suspend 停止监听，quiesce/close/quit 停止监听；`storage.seal/reconcile/release` 同样停止/关闭，storage handle 负责 store/credentials drain/recover/close。端口占用/启动失败不写坏设置；Profile resume/activate 若端口不可用保持 `running=false` 并记录固定错误日志（不含 token），不阻塞 Profile 打开。
- 仅 `server.listen(port, '127.0.0.1')`（IPv4 回环）；请求先校验 `socket.remoteAddress` 属于 `127.0.0.1`/`::1`/`::ffff:127.0.0.1`，否则 403；不监听 `0.0.0.0` 或 `::`，不依赖局域网。`server.unref()` 不独立阻止退出；`suspend/close` 显式 await `server.close` 并 `closeAllConnections`，在途及请求体读取中的连接被关闭但不产生未处理拒绝。
- 认证：要求 `Authorization: Bearer <token>`（Bearer scheme 大小写不敏感，`bearer`/`BEARER` 可；scheme 与 token 间允许一个或多个空格/制表符）；缺失、错误、旧 token、空凭据、畸形（含多余凭据字符/其他位置异常空白）或多 token 均 401，可带 `WWW-Authenticate: Bearer`。token 比较使用 SHA-256 摘要上的 `timingSafeEqual`（常量时间，不按长度提前返回）。无 CORS 响应头；任何带 `Origin` 请求头的请求 403（防浏览器跨站），即使 localhost 页面也不能调用。
- 限流：每个绑定 token 滑动窗口 30 次/60 秒（含 health/run 的所有已认证请求），同步计数保证并发安全，超限 429 + `Retry-After: 60`；同设置保存复用现有 token/监听时不重置计数窗口，仅真正 token 变化/轮换或新监听使用新计数键，rotate 后旧 token 401、新 token 计数重置。
- 路由：
  - `POST /v1/projects/:projectId/schedules/:scheduleId/run`：`projectId`/`scheduleId` 必须匹配 LocalId 形状（1-128 `A-Za-z0-9_-`），否则 400 `invalid_request`；仅 POST（其他方法 405 + `Allow: POST`）。Content-Type 缺失或仅空白按空处理允许，空或 `application/json`（带参数可）允许，只有非空且非 JSON 返回 415。请求体最大 16 KiB（含 Content-Type 分块前累计字节），超限 413；请求体读取 10 秒超时先返回脱敏 408 JSON（`content-type`/`cache-control`/`x-content-type-options: nosniff`/`connection: close`）再安全关闭连接，Node `headersTimeout` 10 秒、socket `requestTimeout` 预留响应时间（10 秒 + 1 秒），请求读取中 suspend/close 清理连接；仅允许空、空白或 `{}`，其他 JSON/非法 JSON/非对象/带字段 400。（请求体边界已由 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 修订：支持可选精确 `{ "input": "..." }` 不可信上下文，其余约束继续有效。）
  - 成功调用 `resources.schedules.runNow({ projectId }, scheduleId, 'api')`，HTTP 状态 200，JSON `{ ok: true, run: <ScheduleRun> }`（`run.source='api'`；`run.status` 可为 `launched`/`failed`/`skipped`，均表示 runNow 已完成并记录受控结果；并发 session 目标预约失败时返回 200 且 `run.status='skipped'`、`reason='日程重叠'`）。（[ADR-0046](0046-local-trigger-interface-untrusted-input.md) 修订 runNow 调用为可携带当次 `input`，command/script 非空输入返回 400 固定错误。）归档/已删除/不可用会话（`ScheduleTargetUnavailableError`）与 `ScheduleInputError('subagent_session')` → 409 `schedule_unavailable`（不是 500）；其他 `ScheduleInputError` → 400 `invalid_request`；未知项目/日程 404；停用/已结束 409 `schedule_inactive`；初始 `pendingLaunch`/启动中的运行 409 `schedule_busy`（`正在投递` 错误分类保留以防其他 schedule 路径透传；并发 session 立即运行按上文返回 200 skipped）；Schedule 服务不可用或监听未就绪 503；其他内部错误 500 固定文案。
  - `GET /v1/health`（需相同 Bearer 认证与限流，拒绝 Origin）返回 200 `{ ok: true }`；非 GET 405 + `Allow: GET`。未知路径（认证后）404。
  - 所有响应 `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、`Content-Length`、`X-Content-Type-Options: nosniff`；错误 JSON 固定为 `{ ok: false, error: { code, message } }`，不含路径、堆栈、原始错误或 token；请求/错误日志不记录 token、Authorization、body。
- 能力边界：默认（`manageSchedules=false`）HTTP 仅能触发已有且 active 的 schedule 的立即运行（`runNow` 语义），不能创建/修改/删除/暂停/恢复/轮换日程，不能创建/触发事件触发器，也不能修改设置/令牌/其他配置；`manageSchedules=true` 时按 ADR-0037 仅增加 session/new-session 提示词日程的 list/create/patch/pause/resume/delete 管理端点，command/script/group/事件触发器/配置仍不可通过 API 管理。（`manageSchedules` 与上述全部日程管理端点已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除，现行 HTTP 仅保留 run/health。）API 来源运行不需要每次原生确认（启用/轮换 token 已确认授权），但 schedule 必须存在、项目可用、目标权限/预检与既有 runNow 校验一致；事件触发器仍仅 `mcp-event`，`ScheduleEventTriggerSchema` 拒绝 `source='api'`。

### Schedule `source='api'` 接入

- shared `ScheduleRunSource`/`PendingLaunch.source` 已包含 `'api'`；`Schedules.runNow` 扩展支持 `'manual' | 'api'`（保持既有 `(binding, id, signal?)` 调用兼容，默认 `manual`，也支持 `(binding, id, 'api')`）；runtime `runNow(id, source='manual')` 将 source 传入 session/new-session/command/script 四条立即运行路径。（[ADR-0046](0046-local-trigger-interface-untrusted-input.md) 追加可选当次 `input`，不改变 source 传播语义。）
- API 来源运行把 `pendingLaunch.source='api'`（new-session/command/script 启动意图）、`run.source='api'`、task `runs` 摘要 `source='api'` 与 `schedule-history.json` `source='api'` 全程传播，失败/跳过 run 的 task `runs` 与 history 同样记 `source='api'`；启动恢复对 pending 按 source（含 api）记 failed「启动中断」不重试。
- 复用既有 runNow 语义：周期额外运行不推进 `scheduledAt`，一次性消耗置 inactive，overlap/preflight/expiresAt/maxRuns/route/Worktree/权限校验/CAS/策略跳过与手动 runNow 一致；manual 调用默认 manual 不回归。并发 session 目标 `runNow` 由 runtime per-schedule 预约互斥：第二次并发调用不重复 followup，写 skipped「日程重叠」并记录 `source='api'` 的 task run/history（HTTP 返回 200 且 `run.status='skipped'`）；初始已有 `pendingLaunch` 的立即运行拒绝为 409 `schedule_busy`，new-session/command/script 并发竞态在后续事务发现 pendingLaunch 时写 skipped「日程重叠」且不清除 pending。API 不调用 event trigger 路径，不新增事件触发来源。

## 替代方案

- 监听 `0.0.0.0`/`::` 或公网/云端 API：扩大暴露面，且需要 TLS/远程认证/配额；明确不做。
- 每次 HTTP 调用弹原生确认：破坏本机自动化体验；改为启用/端口/令牌变更经 guarded 原生确认，token 作为本机能力凭证。
- HTTP 默认（`manageSchedules=false`）允许管理创建/修改/暂停/恢复/删除提示词日程的边界由 ADR-0037 以默认关闭开关扩展；默认关闭时仅开放已启用 schedule 的 runNow，仍不开放事件触发器配置或任意配置管理。（该 ADR-0037 管理扩展已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除/取代。）
- token 明文保存到 settings store 或纳入备份：泄露风险与备份恢复传播风险；protectedStorage 加密或当前 Profile 内存-only，备份排除。
- 允许浏览器 `Origin`/CORS：网页可借用户 localhost 发起跨站请求；拒绝 Origin、无 CORS 头，仅本机非浏览器客户端携带 Bearer。
- 依赖固定端口 4789 不可变：端口冲突无法恢复；端口可配置（1024-65535）且预绑定失败回滚，view 报告 bind 失败状态。

## 后果与风险

- 正向：本机脚本/自动化可在应用运行且 Profile 活动时用 Bearer token 安全触发已启用日程；确认/一致性/令牌轮换/禁用/生命周期与 HTTP 安全边界（loopback、Origin、限流、body、认证、脱敏）有明确契约与测试；token 加密/内存-only 与备份排除降低泄露；Schedule 历史可区分 API 来源（Renderer 已显示“API 触发”）。
- 成本与风险：持有明文 token 的本机进程可在限流内触发日程应立即运行（需用户保护 token 与本机账户）；内存-only 模式重启后需重新启用/轮换，protectedStorage 依赖 OS 后端；端口占用导致保存失败（旧服务保留）或重载服务不运行（view running=false）；HTTP 支持 health/run，默认 `manageSchedules=false` 时仅此之外不可管理；开启后按 ADR-0037 仅增加 session/new-session 提示词日程的受限管理端点（command/script/group/事件触发器/配置仍不支持）（管理端点与 `manageSchedules` 已被 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除，现行接口仅保留 run/health 与可选不可信 input）；限流和请求超时可能使慢目标运行返回连接关闭/超时；配置不进备份，恢复后需重新配置；应用或 Profile 不活动/退出时服务自动停止；单 Profile 一个监听端口。
- 不变量与代码锚点：`automation/api/automation-api.ts` HTTP 安全与生命周期、`automation-api-storage.ts` 密文/内存 token、`app/profile-resources*.ts`/`profile-controller-services.ts` 句柄与服务接线、`kernel/policy/execution.ts` 确认、`privileged-actions/execution.ts` guarded save、`schedule-service.ts`/`schedule-runtime.ts` source api（含并发 session per-schedule 预约与 pending 复检）、`schedule-errors.ts` `schedule_unavailable` typed error、`local-ipc.ts` 两方法、`local-backup-collect.ts` 排除；测试 `apps/desktop/test/automation-api.test.ts`、`schedule-run-now.test.ts` 等，Renderer 对齐由 `apps/renderer/test/browser/settings-automation-api.test.tsx` 覆盖。

## 验证

- Desktop：`apps/desktop/test/automation-api.test.ts`（guarded 确认文案/cancel/unavailable/expectedRevision/非法端口、guarded binding 漂移、端口边界 1024/65535、启用/同设置保存/轮换/禁用/停用态轮换/缺 token 再生、旧 token 401、端口占用预绑定失败回滚旧服务、protected 加密与 store 无明文及 disable/re-enable/rotate 清除旧密文、storage commit 失败回滚监听、protected reload 与配置端口被占用时保持未运行并在释放后 resume 恢复、内存-only 重启不启动与 recover 保留内存 token、Profile suspend/resume/close、备份排除与 verify、真实 loopback 随机端口 HTTP auth/Origin/method/path/content-type/413/429/脱敏、空 Content-Type 与大小写不敏感 Bearer/畸形认证 401、16 KiB 边界/安全响应头/不记录敏感日志、408 慢 body 超时响应与 suspend/close 清理请求读取（无未处理拒绝）、归档与不可用会话 409 schedule_unavailable、loopback 地址校验（`AUTOMATION_API_HOST` 常量与 `isLoopbackRemoteAddress` 纯函数，不实际发起非 loopback 连接）、source='api' 周期/一次性/session/maxRuns/overlap 与失败 session/new-session run/history、并发 session runNow(api) 仅投递一次并记 source='api' overlap history、rate window 同设置保存保留/rotate 重置/窗口过期恢复、并发 suspend 中断在途请求、Profile controller lifecycle、local IPC get/save/scope 校验及 Profile recover 后旧 scope/generation 拒绝）。
- 既有回归：`pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/shared test`（含 `automation-api.test.ts` schema/localMethods 回归）、`apps/desktop/test/schedule-*.test.ts`（含 `schedule-run-now.test.ts` manual source 回归）、`ipc-*`、`profile-storage.test.ts`、`profile-confirmation.test.ts`、`project-removal.test.ts`。
- 门禁：`pnpm --filter @workspace/desktop check-types`、`lint`、`test`、`build`、`pnpm --filter @workspace/shared test`、`pnpm --filter @workspace/renderer test:browser`、`pnpm check:architecture`、`node scripts/check-docs.mjs`、`git diff --check`；`pnpm test:storage` 可选。
- 文档：[automation](../modules/automation.md)、[permission-matrix](../reference/permission-matrix.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[storage-layout](../reference/storage-layout.md)、[testing](../architecture/testing.md)、[development](../runbooks/development.md)、[authorization](../architecture/authorization.md)。
