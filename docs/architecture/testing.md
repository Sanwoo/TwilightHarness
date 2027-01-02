# 测试策略、质量门禁与性能预算

## 测试分层

| 层                | 工具/入口                                                                        | 重点                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop 单元/集成 | `pnpm --filter @workspace/desktop test`                                          | 状态机、权限策略、存储、日志、会话、任务运行时、诊断                                                                                |
| Renderer 单元     | `pnpm --filter @workspace/renderer test:unit`                                    | 状态模型、纯函数、controller                                                                                                        |
| Renderer 浏览器   | `pnpm --filter @workspace/renderer test:browser`（Vitest + Playwright Chromium） | 交互、可访问性、键盘/焦点、异步竞态                                                                                                 |
| Shared            | `pnpm --filter @workspace/shared test`                                           | DTO schema、周期日程、任务控制与属性测试                                                                                            |
| 真实存储冒烟      | `pnpm test:storage`                                                              | Electron 持久化、崩溃恢复、退出重启（Linux CI 用 `xvfb-run`，macOS/Windows 直接运行）                                               |
| 工作台冒烟        | `pnpm test:workbench`                                                            | 真实 Electron 场景：B01 主流程/隔离/重启、B02 权限取消、B03 窗口沙箱与导航拦截、B04 陈旧命令回绝、B05 正式入口无模型引导/无模拟界面 |
| 打包审计          | `pnpm package:installer` / `audit-package`                                       | 资源清单、哈希、原生依赖、冗余入口                                                                                                  |
| 架构/门禁         | `pnpm check:*`、`pnpm test:scripts`                                              | 依赖方向与全仓边界、循环、重复度、注释、文档、未使用导出、许可证、bundle 预算                                                       |

`apps/desktop/test/legacy-fake-readonly.test.ts` 覆盖正式组合拒绝 fake 任务 Job 取消、测试 Harness 显式 `allowFakeModel` 允许取消，以及 orphan 来源守卫。`apps/desktop/test/project-removal.test.ts` 覆盖项目永久删除的完整清理顺序、其他项目/磁盘文件夹隔离、tombstone/orphan/stale Journal session 与 orphan actor/intent/fork:seed 归属清理、残留 UiPreferences 按项目清理、活动任务/排队/子 Agent/未知副作用/Job/Workflow/日程 pendingLaunch/event trigger pending/投递/PTC/进程拒绝无副作用、Schedule 服务缺失 fallback、confirm counts 与 scheduleDigest 同计数内容漂移、ProfileConfirmation 不可用 fail-closed/取消/挂起 abort、commit 重检活动 Job/PTC/process、取消/漂移/revision mismatch、备份 ownership 与重新打开 Profile（reload）、中间失败重试幂等、artifacts 非法 id/symlink 拒绝、IPC removeProject 注册；`policy-confirmations.test.ts` 覆盖确认文案转义、精确 counts 与影响清单；Renderer `apps/renderer/test/browser/settings-project-delete.test.tsx` 通过侧边栏项目设置对话框覆盖删除入口请求、busy/禁用、取消/错误反馈（以 mock `removeProject` 抛错模拟主进程取消/失败）、成功关闭对话框与 Sonner 提示、失败保留对话框与项目状态并经 toast 提示、刷新列表与工作台回退；原生确认由 main `ProfileConfirmation` 负责，Renderer 不弹本地确认且无伪确认对话框；`settings-pages.test.tsx` 与 `workspace-sidebar.test.tsx` 覆盖本地资源页仅保留语音入口、语音模型名称展示、离线目录问号按钮与 Tooltip 必需文件提示及项目设置对话框打开、关闭、焦点返回与项目权限（仅文件访问）/目录授权、无内容页签/草稿/文件快照清单/导入快照；`apps/desktop/test/profile-storage.test.ts` 覆盖当前精确 `projects.json` schema 下的文件引用与当前备份/恢复、旧权限字段与 `draft` 字段拒绝，以及偏好/执行设置精确 schema 拒绝旧字段，`browser-permission.test.ts` 覆盖内置浏览器工具可见性、全局 `browserEnabled`、项目与任务/子代理 `fileAccess` 下 `brokerPermissions`/浏览器会话守卫/下载导入拒绝与授权下载成功；`apps/desktop/test/speech-service.test.ts` 覆盖跨 Profile 共享语音模型缓存且配置目录保持 Profile 私有（见 [ADR-0038](../adr/0038-local-speech-model-cache.md)）。`apps/desktop/test/automation-api.test.ts` 覆盖本机触发接口：guarded 确认文案/cancel/unavailable/expectedRevision/非法端口与 binding 漂移、启用/同设置保存/轮换/禁用/停用态轮换/缺 token 再生、旧 token 401、端口边界 1024/65535、端口占用预绑定失败回滚旧服务、protected 加密与 store 无明文、disable/re-enable/rotate 清除旧密文、storage commit 失败回滚监听、protected reload 与配置端口被占用 reload/resume、内存-only 重启不启动与 recover 保留内存 token、Profile suspend/resume/close、备份排除与 verify、真实启动 loopback 随机端口服务的 HTTP auth/Origin/method/path/content-type/413/429/脱敏错误（loopback 地址检查使用 `AUTOMATION_API_HOST` 常量与 `isLoopbackRemoteAddress` 纯函数，不实际发起非 loopback 连接）、408 慢 body 超时响应及 suspend/close 清理请求读取（无未处理拒绝）、空 Content-Type 与大小写不敏感 Bearer/畸形认证 401、16 KiB 边界与安全响应头/不记录敏感日志、归档与不可用会话 409 `schedule_unavailable`、source='api' 周期/一次性/session/maxRuns/overlap 与失败 session/new-session run/history、并发 session runNow(api) 仅投递一次并记录 source='api' overlap history、rate window 同设置保存保留与 rotate 后重置/窗口过期恢复、并发 suspend 中断在途请求、Profile controller lifecycle、local IPC get/save/scope 校验及 Profile recover 后旧 scope/generation 拒绝；`automation-api.test.ts` 还覆盖仅 run/health 路由与移除的 `/schedules` 管理端点 404、拒绝旧存储 `manageSchedules` 并持久化精确当前设置、`/run` 可选不可信 input（成功/session·new-session framing/大小与类型限制/错误不回显/不持久化/不改配置）、command/script 非空 input 固定 400 与空请求兼容、日志/错误脱敏；Renderer `apps/renderer/test/browser/settings-automation-api.test.tsx` 覆盖“本机触发接口”命名、极简状态去重、无权限范围/能力行、启用/端口/保存/轮换令牌/停用态轮换一次性 token、保存未修改禁用、端口校验、取消/漂移/加载失败与重试反馈和 scope 切换状态；`apps/renderer/test/browser/schedules-trigger.test.tsx` 覆盖日程卡片“外部触发”在运行中复制 curl 命令（含 endpoint/projectId/scheduleId/可选 input/`$TWILIGHT_TOKEN` 占位符）、剪贴板成功失败反馈与未启用/未运行/读取失败禁用态；`schedules-management.test.tsx` 覆盖编辑器预设/3 次预览/默认目标/折叠高级选项、`/scheduled` 管理台分区/项目选择和侧栏未读入口。`apps/desktop/test/runtime-resolver.test.ts` 覆盖内置运行环境轻量状态与完整校验、诊断可重试性（源损坏/缺失/不兼容不可重试并引导重装，已安装/准备目录/staging 本地失败可重试且失败路径清理 `.preparing-*`，源或已安装 payload 根目录被普通文件替换、符号链接目标嵌套 ENOTDIR 与符号链接 manifest 等场景映射为受控 integrity 且不泄漏路径）、pin 缺失/非法与在途 prepare 取消直接断言、pin 目录 EISDIR 在 status/inspection/prepare 中保持 execution 可重试、prepare 执行阶段 ENOENT 保持 execution 可重试且不泄漏路径/子进程输出、悬空/循环符号链接受控文案及取消/单飞边界；Renderer `runtime-resources-toast.test.tsx`、`toast-notifications.test.tsx` 与 `session-delete.test.tsx` 覆盖启动自检静默/修复与取消、忙碌动作时序、迟到响应与 rejected 响应不覆盖更新的推送状态（含 preparing 进度）且不写 actionError、推送失败清理 cancelling、<200ms 快速同 id 复用、StrictMode 下 `useAppToasts` 与重放后实际关闭触发替换的新 `onDismiss`、Sonner 退出窗口内同 id 重建保留内容且不误触发新 `onDismiss`、撤销 toast 重建及单一右上角栈共存/可访问性隔离。工作台场景可用 `node apps/desktop/scripts/workbench.ts --scenario B02` 单独调试；默认无参数运行全部场景。脚本会先构建独立的 `apps/desktop/.harness` 测试入口；B01/B02/B04 等依赖 fake 流的场景启动 Harness 装配，B03/B05 与性能冒烟启动正式产品入口。Harness 与 `.harness/` 不进入 `dist`、安装包或 ASAR，详细边界见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。确定性单元测试继续通过内部控制器与测试夹具使用 fake 模型流（需显式 `allowFakeModel`）。PR 跑核心质量门禁、三平台 `test`（Linux 含 `test:storage`/`test:workbench`）与工作区覆盖率基线；文档、脚本与依赖清单检查按变更路径触发（`.github/workflows/docs-check.yml` 与 `.github/workflows/script-tests.yml`、`.github/workflows/dependency-policy.yml`），仓库健康巡检（未使用导出、注释、维护性、重复度）与性能/变异任务保留为本地/发布前手动命令（见 [ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)），安全扫描见 `.github/workflows/security.yml`。

## CI 分层

`.github/workflows/delivery.yml` 按三段串联，见 [ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)：

- `quality`（仅 Ubuntu）：`lint`、`check:architecture`、`typecheck`、`build`、`check:bundle-budget`，并上传 `bundle-report.json`。
- `test`（`macos-15`、`windows-2022`、`ubuntu-24.04` 矩阵）：每个平台安装 Playwright Chromium 后执行测试。PR 上 Linux 跑 `pnpm test:coverage`、`pnpm test:storage`、`pnpm test:workbench`，macOS/Windows 只跑 `pnpm test`；push 到 `master` 或 `workflow_dispatch` 时三平台都追加 `test:storage` 与 `test:workbench`。Linux 的冒烟使用 `xvfb-run -a`，macOS/Windows 直接运行；`fail-fast: false` 同时暴露三平台失败原因；仅 Ubuntu 同时收集覆盖率并上传报告作为趋势数据。当前 `delivery.yml` 在 Linux test/package job 安装 Chromium 系统依赖与 Linux 沙箱系统包（`bubblewrap`/`socat`/`ripgrep`）并保留关闭宿主 `apparmor_restrict_unprivileged_userns` 的 sysctl 预处理（用于 Chromium 与 user namespace 检查）；Windows 仅在 package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })` 准备步骤（显式使用 `VENDORED_SRT_WIN_EXE`，用于打包后的 PTY 审计）并在安装后调用 `checkWindowsSandboxStatusAsync` 校验 `required`/`installed`/`versionMatches` 等价状态（步骤 `timeout-minutes: 10`），test job 不执行机器级 UAC 安装（当前 Windows 测试不依赖已安装沙盒）；该 CI 变更尚未在真实三平台运行验证，Linux/Windows 真实隔离测试仍待补齐（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。
- `package`（三平台矩阵）：仅在 `push` 到 `master` 或 `workflow_dispatch` 且三平台 `test` 全部通过后运行，执行 SBOM、`pnpm package:installer`、`auditPackage` 与制品上传；PR 跳过。
- 按路径触发的仓库检查：`.github/workflows/docs-check.yml` 在 `docs/**`、`README.md`、`AGENTS.md` 变化时运行 `check:docs`；`.github/workflows/script-tests.yml` 在 `scripts/**` 变化时运行 `test:scripts`；`.github/workflows/dependency-policy.yml` 在依赖清单或 `pnpm-lock.yaml`/`pnpm-workspace.yaml` 变化时运行 `check:licenses`。
- `security.yml`：`dependency-review` 仅在 PR 运行；`gitleaks` 在 PR、push `master`、每周定时与手动触发的全部事件运行；`audit` 仅在每周定时与手动触发运行；CodeQL 在非 PR 事件（push `master`、每周定时与手动触发）运行，避免与交付/依赖工作流重复。

## 进程沙箱隔离回归

`@anthropic-ai/sandbox-runtime` 迁移后的真实验证不能只依赖单元测试或 fake runner；但当前 Linux/Windows 真机自动化覆盖尚未补齐，文档与门禁不得宣称三平台真实隔离矩阵已通过：

- 已实现的策略/行为测试：`apps/desktop/test/sandbox-policy.test.ts` 覆盖策略配置（写根、默认写例外封堵、`denyRead` literal 路径、`read-only` 零写、网络 allowlist、TMPDIR 重写）、POSIX/Windows 命令转义、敏感路径、`danger-full-access` 绕过与受限失败 fail-closed、support 边界与 session 失败传播（不含 preserve-fds 断言）；`network-policy.test.ts` 覆盖白名单归一化（拒绝单标签主机（`localhost` 例外）、`*.com`、未加方括号 IPv6、前导零端口；支持带方括号 IPv6 与 IPv4-mapped IPv6）、确认文案/扩权、项目/任务/日程/group 显式快照与 `clearNetworkAllowlist` 恢复继承、缺失白名单旧目标被拒绝、group 更新显式列表覆盖/未显式保留、委派子会话动态继承父白名单与父收紧/清除级联、workflow 白名单变更取消、事件触发器确认/运行文案与落盘一致；`schedule-*.test.ts` 覆盖固定命令/脚本与 MCP 事件触发器的 `never` 策略、显式快照及缺失白名单旧数据被精确 schema 拒绝；Renderer 测试覆盖项目/任务/日程白名单编辑与 `clearNetworkAllowlist`。
- 真实隔离当前仅 macOS：`apps/desktop/test/sandbox-runtime.test.ts` 以 `macOnly` 仅在 macOS 运行，覆盖 workspace-write 写入允许/拒绝、`read-only` 零写与 `srt` 默认可写例外、`denyRead` 拒绝、默认断网阻断 loopback、fd 7 控制通道。Linux 的 `bwrap` functional probe、`cleanupAfterCommand()` 与 fd 7 控制通道（Linux 不注入 preserve-fds，bubblewrap 无此选项，fd 7 未启用/待后续真机方案）、Windows 的 `checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`、`seclogon`、`loopback-mismatch`、`credPresent`）检测尚未由真机隔离测试验证；`windows-sandbox.test.ts` 仍存在且仅在 Windows 运行，只做状态类型探测。`windows-sandbox-settings.test.tsx` 以 mock 客户端覆盖非 Windows 不挂载、Windows UA 下状态展示与安装/卸载（含卸载二次确认）busy/`aria-busy`/toast；`windows-setup-lifecycle.test.ts` 覆盖安装/卸载串行队列、退出等待、超时取消与关闭后拒绝新操作；Windows 设置入口、共享契约 IPC 与 `sandbox.ts` 安装/卸载函数仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试，Windows 真机 UAC、状态与卸载流程尚未验证。`srt-vendor.test.ts` 校验 `srt-vendor-manifest.json` 的完整包文件/vendor 固定摘要与 lockfile tarball integrity、安装包树无额外/缺失文件、许可证文本摘要与策略覆盖、`SRT-VENDOR-NOTICES.md` 生成一致性（含 symlink CLI）、CycloneDX SBOM 扩展幂等性/scope/跨 target 组件与 `--check` 校验。
- 尚未补齐：Linux/Windows 真机隔离回归（写隔离、`read-only` 零写、`denyRead` canary、默认断网/域名白名单/loopback、PTY 与 fd 7、取消后无残留进程/Job、并发工作区/信任域隔离、日程命令/脚本与事件触发器 `never` 策略）、Windows `srt-win` 真机 UAC 安装/状态（非提权 `cannot-read`、`seclogon`、`loopback-mismatch`、`credPresent`）/升级重装/卸载清理测试（应用内三个固定 IPC 与执行设置入口已接入，但仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试，真机尚未验证）、跨平台 fd 7 真机验证（macOS 已测；Linux 不注入 preserve-fds、fd 7 控制通道未启用/待后续真机方案；Windows `srt-win` 可能不转发额外句柄或遮蔽环境）。`.github/workflows/delivery.yml` 已配置 Linux `bubblewrap`/`socat`/`ripgrep` 安装与 AppArmor userns sysctl 预处理，并仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })` 准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`；test job 不执行机器级 UAC 安装），但尚未在真实三平台运行验证；`sandbox-runtime.test.ts` 在 Linux/Windows 跳过是当前已知限制。
- 补齐后的验收要求：Linux 依赖缺失或 user namespace/AppArmor 受限、Windows 未安装/版本不匹配/状态非 ready、`srt` 初始化失败时必须断言 fail-closed 且不启动无约束替代进程；只有显式 `danger-full-access` 可绕过并仍触发 main 原生确认与审批；Windows alpha 限制（沙箱内 Schannel 客户端如 PowerShell `Invoke-WebRequest`、.NET、`winget`、Schannel Git 不可用；Git Bash/ConPTY/PTY/fd 7 需真机验证；受限子进程 HOME/TEMP/APPDATA 使用共享 `srt-sandbox` 账户 profile/temp 而非每进程私有目录；enforcement partial）需文档化与真机验证。旧 DSH ACL runner 与旧打包项已移除，不再依赖打包阶段单独步骤；既有全量质量门禁与覆盖率基线保持不变。

## 覆盖率

`pnpm test:coverage` 通过 Turbo 聚合三个工作区并输出 LCOV：

- Desktop：`node --test --experimental-test-coverage`，初始门槛为行 73 / 分支 71 / 函数 65（以最近一次 `pnpm test:coverage` 报告为准，只升不降）。
- Shared：构建启用 `sourceMap`，覆盖率脚本使用 `--enable-source-maps` 映射回 `.ts`，初始门槛行 92 / 分支 86 / 函数 78。
- Renderer 单元：Node 内置覆盖率（含 `src/**/*.ts,tsx`），初始门槛行 67 / 分支 74 / 函数 44。
- Renderer 浏览器：Vitest v8 覆盖率，初始门槛行 72 / 分支 51 / 函数 59 / 语句 68。

**当前基线（最新门禁实测）**：Desktop 约 73.9% 行 / 72.2% 分支 / 66.0% 函数；Shared 约 93.0% / 87.2% / 79.5%；Renderer 浏览器约 73.1% / 51.5% / 60.0%；Renderer 单元约 69.6% / 76.3% / 46.0%。领域/关键不变量模块（权限策略、存储格式、任务状态机、日程 occurrence/cron、团队任务规则、诊断脱敏）目标为 ≥95% 行 / ≥90% 分支；每次迭代只升不降，安全判定与存储格式关键分支要求 100% 覆盖。

**补丁覆盖率与整体覆盖率的边界**：按 [ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)，不再统计或阻断 PR 的 diff 行覆盖率，也不保留 `coverage-allowlist.json`。工作区整体覆盖率基线与 `pnpm test:coverage` 仍作为质量信号和防退化底线；覆盖率报告可上传供趋势查看，但不再为 Electron 接线、重构格式变动维护豁免清单。测试是否有效仍由行为断言、关键路径测试、三平台功能测试与 Electron 冒烟共同保证，不能用整体覆盖率数字替代。

## 属性测试与可访问性

使用 `fast-check`（devDependency，按目录声明）覆盖：

- `packages/shared/test/properties.test.ts`：canonical JSON 确定性/往返、DTO schema 往返与未知字段拒绝、周期日程 occurrence 网格与严格推进。
- `apps/desktop/test/properties.test.ts`：路径 containment 防逃逸、任务 version/attempt 陈旧写入拒绝、暂停转移幂等。
- `packages/shared/test/team-task-rules.test.ts`、`schedule-cron-reminders.test.ts`、`schedule-state.test.ts`、`schedule-history.test.ts`、`schedule-events.test.ts`、`schedule-policy.test.ts`、`schedule-command.test.ts`、`schedule-script.test.ts`、`schedule-rrule.test.ts`、`schedule-tools.test.ts`：团队任务状态矩阵、cron 规范化、时区/DST、提醒 framing、RRULE 有界子集、Schedule 精确 schema 拒绝旧盘结构、group IPC、运行历史（含 command/executionKind 配对校验与缺失 executionKind 拒绝）、事件触发器（session/new-session/command/script 目标、仅 expiresAt/maxRuns policy、completedRuns 必填）、策略 schema/jitter 与 command/script target/policy 校验、运行历史与事件触发器 schema 校验。
- `apps/desktop/test/schedule-*.test.ts`：覆盖 Schedule 运行协议、独立历史 store/备份/字节预算/裁剪/游标/对账/unread+markAll/status 过滤/prune 快速路径语义/command 历史/同 runId 元数据保留、session 批量投递失败与跨 store 历史失败、投递中 title/prompt 编辑不重复与回执快照、flush 失败记录及重试重复边界、慢 I/O 不阻塞管理与 dispose、new-session preflight/launch 取消与 dispose 等待/恢复对账、incomplete task failed、suspend/resume 悬挂 preflight/事件 drain、run now、session 暂停恢复与 fake/非真实关闭、周期 Worktree 与安全清理/blocked 重试/缺失绑定对账 removed/历史 T1-T2 与待执行输入守卫/按会话锁与后台 taskControl fail closed/项目边界、多项目 group 一致性/分叉/原子更新/权限/漂移/get/delete 确认、MCP 事件匹配/不可信包装/真实 Host 大 payload/限流/重叠/预检失败停用/恢复/clearFilter/enabled server/投递中 trigger update-delete 拒绝、executionPolicy 透传、Agent 工具确认桥与漂移、IPC 授权边界；`schedule-policy.test.ts` 与 `schedule-command.test.ts` 覆盖 policy schema 范围校验/替换/清空/group/确认绑定、确定性 jitter（含跨下一 occurrence）、expiresAt/maxRuns/overlap parallel、timer 自动 preflight/session resolve/followup 安全重试与耗尽/不重试边界、手动失败不写 retryState/不漂移计划与 arm timer、异步 preflight 最终 claim 复检、reconfirm 过期/maxRuns 拒绝、route model 一致性、group 单副本 update/pause/reconfirm/delete 锁定、Agent 工具完整 task policy 绑定/确认策略 diff/漂移拒绝、timer/manual pending 双向竞争、command CRUD/event command 允许/group/parallel/retry 拒绝与 timeout 1-300、host 授权 cwd/preset/timeout、真实 `createSchedules` Host + fake ProcessHost 集成执行与 fake host 权限撤销触发真实 `runScheduledCommand` guard 轮询取消、history.command/executionKind、runNow/suspend/dispose/最终 claim skip/启动中断恢复。`schedule-script.test.ts` 覆盖 script CRUD/policy 拒绝 overlap/retry/timeout 1-300/group·session 停止移除排除、jitter/expiresAt/maxRuns 跳过与异步 preflight 后 final claim 复检、reconfirm 过期/maxRuns 拒绝、timer/runNow/一次性和跨计划 requestDrive、预检失败/非零/超时/取消/授权失败不重试、pending 竞争、suspend/dispose/启动恢复、真实 Host + fake ProcessHost startNode cwd/policy/timeout、guarded create/update/reconfirm/run 确认与 binding 漂移、权限撤销 guard 取消、缺失工作区预检失败不启动、history.executionKind=script；`schedule-events.test.ts` 覆盖 command/script 事件 CRUD、policy 替换/{} 清空确认 diff/confirm 漂移、completedRuns/list、固定动作无事件 payload 注入、maxRuns/expired 停用、非零（含 runner error 与 exitCode）·超时·取消保持 active 与无 exitCode 启动失败/授权失败/预检失败停用、重叠保留 pending、new-session pending overlap skip 保留 pending 与重启恢复对账、全局 backlog 16 丢弃/限流、旧 generation suspend 丢弃、guard inspect 在途 delivery 拒绝、suspend/启动 pending 恢复不 inspect、session/new-session completedRuns 与限额回归；`schedule-tools.test.ts` 覆盖 Agent 对 command/script 的隐藏/拒绝、按资源 `executionPolicy.allowFakeModel` 的 fake 允许/拒绝与非真实模式拒绝，以及 fork/guarded 路径的资源策略拒绝；`schedule-host.ts`/privileged automation 在 Harness 策略下保留假会话允许。Renderer `schedules-new-session.test.tsx`、`schedules-phase2.test.tsx` 与 `settings-schedule-lifecycle.test.tsx` 覆盖日程/策略/命令/脚本/事件/历史界面（含 history 渲染未知 `executionKind` 不回退），`composer-layout.test.tsx` 覆盖未知 `modelMode` 不显示模型选择器与目录告警；不存在独立 act 告警门禁断言，仅要求新增测试尽量不引入 React `act(...)` 告警。

Renderer 浏览器测试使用 `axe-core` 对主工作台导航壳执行 WCAG A/AA 自动检查（`test/browser/accessibility.test.tsx`），并对侧栏焦点陷阱、inert、键盘快捷键做浏览器断言。Vitest 浏览器 provider 通过 `pnpm` patch 固定 `@vitest/browser-playwright@5.1.2` 的测试 iframe 查找：从当前 `iframe[data-vitest="true"]` 元素获取 `Frame`，避免上游竞态（vitest#11928）在复用测试页时命中上一文件已卸载的 frame；升级到包含修复的版本后删除 `patches/@vitest__browser-playwright@5.1.2.patch` 与 `patchedDependencies`。Renderer 构建与浏览器测试共用 React Compiler Babel preset 与同一排除规则：应用源码（renderer 与 `packages/ui` 非 shadcn 部分）编译运行，`packages/ui/src/components/*` 从 Babel 编译范围显式排除以保持 shadcn 上游原样（同时兼容 POSIX 与 Windows 路径分隔符），浏览器测试同时排除测试文件以保留 per-case fixture 闭包；`vite.config.ts` 的 `compilerLogger` 仅记录非 shadcn 源码的 `CompileError`，不记录 `CompileSkip` 跳过提示。

Toast 与操作反馈边界由 `toast-notifications.test.tsx` 覆盖：单一右上角展开栈在桌面/移动端 56px 偏移下避开工作区工具栏，持久与瞬时 toast 共存时互不重叠、不缩放、操作按钮可点击命中且始终在视口内，大量 toast 时限高滚动并保持 `data-visible`/`data-expanded` 状态一致；隐藏/折叠非前景/退出中的 toast 设 `inert`/`aria-hidden`，自定义 `AppToast` 容器为 `aria-live="off"`；`plugin-workspace.test.tsx` 覆盖 `inspect` 来源读取失败恢复 inline 且无 toast、插件 MCP secret/OAuth 写失败经 toast；`settings-pages.test.tsx` 与 `composer-layout.test.tsx` 覆盖语音取消准备/取消捕获失败经 `ipcErrorMessage` 脱敏 toast 且不写 inline/原始 IPC 错误。反馈文案明确性由 `ipc-confirmation.test.ts`（模型配置缺失时任务 IPC 返回具体中文指引）、`new-task.test.tsx`（新建任务权限错误经 toast 显示具体原因且输入保留）、`interaction-ownership.test.tsx`（工作区加载兜底与会话打开失败全程显示具体错误文本和重试按钮）、`legacy-fake-readonly.test.ts`（Renderer 取消 Job 时主进程收到中文取消原因）及设置/资源/自动化回归共同覆盖。

## 变异测试

`pnpm test:mutation` 使用 StrykerJS（配置见 `stryker.config.json`），首批变异目标为任务状态转移、应用生命周期与应用策略共享模块；保留为本地/发布前手动命令，输出 `coverage/mutation/mutation.json`。门槛：关键模块变异分数 ≥80%；安全策略目标 ≥90%；结果达标后再发布。

## 确定性要求

- 测试默认不访问真实网络；live provider smoke 仅在显式凭据下手动运行。
- 使用 fake clock/可控调度器替代真实等待；浏览器测试经 `settleBrowserTest` 等显式 flush。
- TypeScript 严格选项统一在 `packages/typescript-config/base.json`（含 `exactOptionalPropertyTypes`），各包不得关闭或降级。
- 新增测试尽量不引入 React `act(...)` 告警与构建 warning（当前无独立 act 告警门禁断言）；Renderer 浏览器测试使用 headless Chromium，CI 需在运行覆盖率前安装 Chromium。
- 测试文件按生产模块或权限域定位；大测试拆为表驱动矩阵与共享 fixture builder。

## 门禁命令

根目录执行顺序：`pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`；PR `quality` 执行 `pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm check:bundle-budget`。PR 三平台 `test` 矩阵执行 `pnpm test`（Linux 以 `pnpm test:coverage` 替代并保留工作区覆盖率基线），Linux 额外执行 `pnpm test:storage`、`pnpm test:workbench`；push 到 `master` 或 `workflow_dispatch` 时三平台都执行 `pnpm test`、`pnpm test:storage`、`pnpm test:workbench`（Linux 冒烟使用 `xvfb-run -a`）。当前 CI 尚未运行 Linux/Windows 真实沙箱隔离与 Windows 真机安装/清理测试；`delivery.yml` 已配置 Linux 沙箱系统包，并仅在 Windows package job 保留安装准备步骤及安装后状态校验，但尚未在真实三平台运行验证（见上文与 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。按路径触发的 `docs-check` 在文档变化时执行 `check:docs`，`script-tests` 在脚本变化时执行 `test:scripts`，`dependency-policy` 在依赖清单/锁文件变化时执行 `check:licenses`。`check:unused`、`check:comments`、`check:maintainability`、`check:duplication`、`test:perf`、`test:mutation` 保留为本地/发布前手动命令；`check:unused` 已通过；`check:maintainability` 已通过（当前登记 43 个文件和 201 个函数基线豁免，新增代码不应新增豁免）。安全 workflow 在 PR 执行依赖审查，gitleaks 覆盖 PR、push master、定时与手动触发，`check:audit` 仅在定时/手动触发执行，CodeQL 在 push master、定时与手动触发执行；发布流水线在三平台 `test` 通过后执行 `pnpm package:installer`、平台打包审计（含完整 srt 包固定摘要与 lockfile integrity）与源码/锁文件 SBOM（随后由 `srt-vendor-sbom.ts` 合并 `srt` vendor 文件哈希与组件并 `--check` 校验，见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)）。

`pnpm check:docs` 校验必需文档、本地链接、本地锚点、`§x.y` 章节引用与 Mermaid 围栏；`pnpm check:comments` 校验模块头/公开 JSDoc/禁用注释/TODO 登记；`pnpm check:maintainability` 以文件 300 行、函数 60 行、近似复杂度 15 为门槛并登记可移除豁免（按当前门禁实测与 `scripts/maintainability-allowlist.json` 为准；当前已通过并登记 43 个文件和 201 个函数基线豁免）；`pnpm check:duplication` 预算 3%（当前 0 候选块）。发布检查清单见 [构建、打包与发布](../runbooks/release.md)。

## 性能预算

性能治理采用“确定性预算进 PR、统计型基线与变异测试作为本地/发布前手动检查”的分层方式，避免共享 CI runner 抖动阻塞日常提交；原 Nightly 任务已由 [ADR-0009](../adr/0009-testing-ci-and-quality-gates.md) 移除。

### 渲染产物预算（PR）

`pnpm build` 后执行 `pnpm check:bundle-budget`。脚本读取 `apps/renderer/dist/.vite/manifest.json` 与对应资产，使用 Node 内置 `gzip` 统计 JS/CSS 的 gzip 大小，并与 `scripts/bundle-budget.json` 比较：

| 指标                      | 当前预算 |
| ------------------------- | -------- |
| 总 JS/CSS gzip            | 1010 KiB |
| 最大单 chunk gzip         | 140 KiB  |
| markdown-vendor 分组 gzip | 50 KiB   |
| Shiki on-demand 独立 gzip | 340 KiB  |

报告写入 `apps/renderer/coverage/bundle-report.json` 并随 CI 产物上传。预算来自当前基线加安全余量；优化或新增依赖后按下文规则收紧。2026-12-30 将非 shadcn 渲染器源码与共享复合组件纳入 React Compiler 覆盖并移除手动 `memo`/`useMemo`/`useCallback` 后，编译器自动生成的缓存代码使总 gzip 实测为 1000.5 KiB，因此总预算由 980 KiB 上调至 1010 KiB。

Renderer 的 Shiki 高亮运行时与语言语法经 `src/workbench/markdown/shiki-runtime.ts` 动态入口按需加载；`check-bundle-budget` 将仅由该动态入口及其 Shiki 包内语言动态导入可达、且不属于应用入口图的分块汇总为报告中的 `shikiOnDemand` 并按独立上限 `shikiOnDemandGzipKb`（340 KiB）校验，不纳入 `totalGzipKb` 的 1010 KiB 应用预算。与应用的共享 chunk 及非 Shiki 动态入口仍计入应用预算，应用自身增长仍须在 1010 KiB 内解决。只要任一应用入口（manifest `isEntry`）沿静态 `imports` 可达 `shiki-runtime.ts`，或该运行时不再是 `isDynamicEntry`，测量直接失败以保护按需加载边界；完整决策、替代方案与清理条件见 [ADR-0040](../adr/0040-shiki-on-demand-bundle-and-terminal-output-safety.md)。

### 共享逻辑微基准（手动/发布前）

`pnpm test:perf:shared` 运行 `scripts/perf/shared-logic.mjs`，使用 Node 内置 `performance.now()`，每个场景预热 2 次、采样 5 次取中位数，不依赖额外基准框架。场景：

- `schedule-cron-200`：200 次 cron occurrence 解析（时区与 DST 语义）。
- `schedule-daily-dst-500`：500 次跨 DST 的每日 occurrence。
- `canonical-json-2000-turns-x50` / `snapshot-json-2000-turns-x50`：2000 条会话历史的确定性序列化/快照校验（大历史数据形状代理指标）。

基线为版本 2 的按平台映射（`baselines["<platform>-<arch>"]`），每项记录 `nodeVersion`、`environment`、`recordedAt` 与场景结果，默认容差比例 `toleranceRatio: 2.5`；只有存在当前平台基线时才进行回归比较，首次在某平台运行且无基线时只生成报告并提示在该平台记录基线，避免跨平台 CPU 差异误报。超限即失败。当前已登记 `darwin-arm64`（本机）与 `linux-x64`（标准 `node:24.22.1-bookworm` linux/amd64 容器采样）基线；若运行环境 CPU 存在漂移，可在目标机器执行 `node scripts/perf/shared-logic.mjs --environment=<env> --update-baseline` 更新对应平台基线（保留其他平台条目）并在 PR 说明硬件与原因。报告写入 `coverage/benchmark-shared.json`，包含平台、Node 版本、环境、是否参与比较与结果。

### Electron 启动与内存冒烟（手动/发布前）

`pnpm test:perf:desktop` 运行 `apps/desktop/scripts/performance.ts`：离线启动正式生产入口（真实 main/preload/renderer；不装配测试 Harness，也不存在模拟模式选择器），测量：

- 进程启动到 `window.harness` 可用（`startupToHarnessMs`）；
- 到应用壳稳定可交互标记 `[data-app-ready="true"]` 可见（`startupToInteractiveMs`），并断言页面不存在“模拟模式”按钮；
- Electron `app.getAppMetrics()` 的主进程/单个 Renderer/总工作集内存。

初始绝对上限写在脚本内（启动 15s/20s，主进程 512MB，Renderer 1024MB，总 1536MB），用于拦截极端退化；报告写入 `apps/desktop/coverage/performance-report.json`，由本地/发布前手动运行生成并按需归档。稳定 1–2 个迭代后再按中位数与相对基线收紧。

### 大历史与 IPC、调整规则

大历史会话的渲染/分页延迟由现有 Renderer 浏览器交互测试与 B01 工作台场景覆盖回归；纯逻辑历史序列化由共享微基准量化。后续若补充合成大 Profile 的真实 Electron 分页基准，应沿用同一 JSON 报告与容差规则。

- 预算调整必须在 PR 中记录测量环境、当前值与原因；只为真实性能改进或依赖变更导致的合理变化上调。
- 性能失败先区分绝对预算超限与相对基线容差超限；禁止以重跑掩盖持续退化。
- 不得通过关闭预算检查、跳过手动性能检查或忽略性能报告来“修复”失败。

ADR：[ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)、[ADR-0040](../adr/0040-shiki-on-demand-bundle-and-terminal-output-safety.md)、[ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)。
