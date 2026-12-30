# 模块：extensions

**责任范围**：Agent Plugins/Codex 外部插件包解析、校验、缓存、生命周期与兼容性报告；插件 Skills 与 MCP server 投影；技能（Skills）路径、设置与受信任技能清单/摘要。
**不拥有**：工具注册表实现（execution/tools）、MCP 连接与秘密存储（capabilities/mcp）、Profile 生命周期（app/profile）。

## 关键文件

- `plugins/plugin-manager.ts`：v2 插件管理（本地目录检查/安装/更新/启停/卸载、收据幂等、Skills/MCP/Hooks 运行时投影；加载时丢弃旧 v1 记录与收据）。
- `plugins/plugin-hooks.ts`：Hooks Phase 3A/3B/3C/3D 解析、信任匹配（内容摘要 + 配置哈希）、command/mcp_tool 隔离执行、输出与超时限制、按 Manager/Profile hook scope 隔离的后台任务与 spill 串行队列（spill 8 文件/16 MiB GC，失败恢复/容量测试）、结构化 fail-open 诊断与 updatedInput 映射校验。
- `plugins/agent-plugin-package.ts`：portable/legacy manifest 解析、固定组件发现、兼容性报告、内容摘要与不可变缓存物化。
- `plugins/plugin-package-tree.ts`：限定文件/目录/容量与链接拒绝的包快照读取。
- `builtin/builtin-runtime.ts`、`builtin/general.ts`：内置 `general` 内部模块，直接向 ToolRegistry/TrustedSkills 注册工具、技能、设置与资源槽位，不再经旧 `PluginHost`/v1 manifest 激活路径或单独打包的 host 入口。
- `skills/skill-paths.ts`、`skill-settings.ts`、`filesystem-skills.ts`、`trusted-skills.ts`、`trusted-skill-manifest.ts`：文件系统技能与内置/插件注册技能摘要。插件技能通过 `TrustedSkills.register(name, PluginSkill)` 注册，支持 SKILL.md（64 KiB 字节）及最多 64 个 `references/`、`scripts/`、`assets/` UTF-8 附带文件（单文件 64 KiB 字节、合计 256 KiB 字节）；停用立即撤回并持久化技能与 MCP 工具 pin；插件技能读取结果附带只读安装包根路径，启用且兼容的缓存根作为只读 workspace 文件与 Shell cwd 授权根开放（写入拒绝，禁用/卸载立即撤回，模型文件工具不隐式开放 `PLUGIN_DATA`）。

## 不变量

- 外部插件只接受 Agent Plugins 1.0 portable（根 `plugin.json` + 固定 `skills/`、`mcp.json`）或兼容 `.codex-plugin` / `.mcp.json` 布局；其他 `$schema` 版本拒绝；schema 不联网获取。
- 不在 main 或 Renderer 执行插件 JavaScript/UI；`interface` 元数据用于详情/安装预览展示；本地 `./assets/` 图标/logo 经 PNG/JPEG/WebP 魔数与 24 KiB 大小校验后嵌入 data URL，manifest 直接 data URL/远程/SVG/越界资产报告 ignored，Renderer 仅渲染白名单 data URL；旧 `hostEntry` / `clientEntry` / 插件工具、设置、资源槽位不进入外部契约。插件契约固定 `manifestVersion: 2`，不兼容也不迁移 Twilight v1 记录与收据，旧 v1 状态在加载时被丢弃；外部插件 catalog 仅含 `{ id, version }`，内置 `general` 目录使用独立 schema。
- 包校验与内容摘要由 main 执行：拒绝符号链接、路径穿越、特殊文件与超限包；安装以重读校验 + 临时目录原子替换进入不可变缓存；确认后内容漂移拒绝。
- `sse`、apps、browser extensions 不执行并进入结构化兼容性报告；MCP OAuth 由 `mcp-oauth.ts` 支持；Hooks 执行 Phase 3A/3B/3C/3D 事件与机制（`SessionStart`/`UserPromptSubmit`/`PreToolUse`/`PostToolUse`/`SessionEnd`/`PermissionRequest`/`Stop`/`Interrupt`/`PreCompact`/`PostCompact`/`SubagentStart`/`SubagentStop`/`PreModelRequest`/`PostModelRequest`，`command`/`mcp_tool`，`commandWindows`、`async` 后台与 256 KiB 输出 spill）默认未信任不执行，信任绑定内容摘要与配置哈希并经 `trust-hooks`/`revoke-hooks` 管理；command hook 子进程使用最小化环境（仅 PATH/临时目录/locale/Windows 必要变量与插件注入变量），不继承宿主秘密环境变量；后台 async 任务与并发上限按 Manager hook scope + pluginId 隔离，撤销信任/禁用/移除/更新/关闭同时中止本插件在途和后台 hook；`Stop` 仅在终态 `stop` 边界执行，`mcp_tool` 目标 server 仅在唯一解析为本插件已投影 server 或手动 MCP 时调用并拒绝同名歧义/未投影；fail-open 诊断按 `(pluginId,event,message)` 合并计数、≤500 字符并持久化到 Manager 状态（最多 64 条）供问题诊断展示，插件移除时清理；`UserPromptSubmit` 取真实用户输入且 `deny`/`block` 以非致命 blocked 回复阻断本次请求并保留原因（多模态按文本块拼接 prompt），`Stop` 的 `continue`/`block` 继续一轮，`PreToolUse` 的 `updatedInput` 按目标工具实际生效 schema 校验；`prompt`/`agent` hook 不执行。
- 插件 MCP server 经 `McpSettingsStore.pluginServers` 独立分区与 `McpService.setPluginServers` 投影，复用连接、工具发现、审批、诊断与 `mcp__<server>__<tool>` 命名；安装/更新/启用前预校验完整投影并在失败时清理新缓存且不写记录，attach/启动时把历史坏配置降级为 `runtime:mcp` 兼容性报告避免阻断 Profile 激活；OAuth 服务通过 `mcp-oauth.ts` 执行授权码+PKCE loopback 流程、DCR/provided/CIMD client（CIMD 校验 clientId 元数据文档）、`discovery: true` 自动发现端点（元数据流式字节上限与 HTTPS/loopback 限制，授权确认前经 `previewMcpOAuth` 展示解析端点 origin，确认后复用同一 resolved config 避免端点漂移）、token 受保护存储与 401 刷新（钉扎授权时解析的 endpoints/clientId/resource/CIMD auth method；缺少 endpoints 时要求重新授权；同一 OAuthStore+serverName+binding+OAuth 配置身份并发刷新 single-flight，绑定按 serverName 的 epoch 与源 token CAS，失败不缓存可重试；DCR client 在换码成功前不持久化，失败/取消保留旧授权；回调错误仅白名单映射；插件卸载/移除/清除保留凭据清理 OAuth 经协调 `clearOAuth`（回退 `writeOAuth(key,null)`）递增 epoch，防止在途刷新写回），状态按插件身份+serverName 隔离；`retainedOAuthOwners` 保留显式卸载保留的授权；保留凭据在 Manager 视图以仅含 pluginId 与数量的摘要暴露，受保护 `clear-retained-credentials` 仅允许清理未安装插件并逐个清除 OAuth 授权与秘密引用（确认文案不含 secret/ref）；手动 MCP 使用 exact `ManualMcpOAuthConfigSchema` 支持自身 OAuth 配置但禁止 `authScope`/额外内部字段（保存拒绝插件 `authScope`/内部字段，加载旧 `authScope` 手动记录时剥离该字段与旧 `oauth`）；手动 OAuth 令牌绑定 serverName+URL+OAuth 配置身份并在删除/身份变化/切离认证时清除 refs，仍与插件按 `pluginId\0serverName` 的 OAuth 隔离（见 [ADR-0047](../adr/0047-mcp-settings-dialog-and-manual-oauth.md)）。与手动 MCP 或其他插件重名时拒绝安装/启用。用户秘密通过 `plugins:secret` / `PluginManager.setMcpSecret` 以确定性 secretRef 绑定，记录只保存键标记，清除/停用/卸载/更新清理不再引用的秘密；卸载默认清除该插件的秘密引用与 OAuth 授权，`retainCredentials: true` 时显式保留（`retainedSecrets`/`retainedSecretOwners` 跨重启保留、投影时传递并在重装时自动恢复绑定；更新移除 OAuth server 声明时清理旧 OAuth key；secret 轮换只重启引用受影响 secretRef 的连接），`removeData: true` 单独控制 `PLUGIN_DATA`。
- 插件身份为 `name@marketplace`；记录 `id` 为完整身份，`manifest.id` 为插件名。本地 marketplace 通过 `marketplace:<绝对目录>#<插件名>` 解析 `.agents/plugins/marketplace.json` / `.claude-plugin/marketplace.json` 的 local 条目；Git `git-subdir`/`url` 条目与顶层 `git:<url>[?ref|sha|sparse=...]#<插件>` / `owner/repo[@ref]#<插件>` 来源经加固 `git` 调用解析到 `cache/git/<urlHash>/<resolvedSha>` 并记录 `gitSha`，Git marketplace 名称绑定 canonical 仓库 URL 并校验 catalog 名称与 manifest 一致；Manager 打开时清理临时 Git 快照；npm 来源未支持。启用/更新/移除的插件 Skills 在后续 model step / 下一轮反映到实时 skill catalog（对齐 Codex、Claude Code、OpenCode），已进入上下文的旧技能正文与历史 catalog 不追溯改写；禁用/卸载立即从后续 catalog/`read_skill`/工具目录撤回技能、持久化技能撤回 pin 并移除 MCP server。Manager 在打开完成后与 install/update/remove 后在串行队列内清理无记录引用的孤儿缓存快照（保留 enabled/disabled 记录与 git/staging，不跟随 symlink，失败不阻断打开）；包检查与物化统一 128 MiB 上限；技能名在解析阶段按与 `TrustedSkills.register` 一致规则校验；同包技能重名直接拒绝；插件技能优先级低于用户/工作区技能；与内置、其他已注册插件技能或 Profile 文件系统（用户/工作区）技能重名时跳过并写入记录级兼容性报告，不静默改名。
- 安装/更新/启用与 Hooks 信任需原生确认（`plugin-management`）；Agent Plugins 不执行安装期脚本，无构建脚本许可动作或收据字段。
- 受信任技能按字节计算 SHA-256（LF 固定；`trusted-skill-manifest.ts` 是内置清单来源）；打包产物由审计验证。
- 新增技能根目录/修改技能设置属于受保护变更。
- 内置 `general` 的 `skills`/`ptc`/`browser` 设置通过 `BuiltinRuntime` 内置模块与 `getBuiltinCatalog`/`readBuiltinSetting`/`writeBuiltinSetting`/`readBuiltinResource` IPC 提供；Renderer 插件页管理外部 Agent Plugins，内置能力入口不变。

## 端口

消费 `CapabilityResources`（`mcp` 可选桥接）、`ExecutionResources`、`ProfileScopeResources`、`PluginRuntime`、`TrustedSkills`。

## 测试入口

`agent-plugin.test.ts`、`plugin-hooks.test.ts`、`plugin-skill-root.test.ts`、`subagent-settlement-hooks.test.ts`、`builtin-plugin-settings.test.ts`、`mcp-settings.test.ts`、`mcp-oauth.test.ts`、`mcp-concurrency.test.ts`、Renderer `plugin-manager-model.test.ts` / `plugin-workspace.test.tsx`。

文档：[Agent Plugins 运行时 ADR](../adr/0030-agent-plugins-portable-runtime.md)、[打包供应链 ADR](../adr/0010-packaging-runtime-supply-chain.md)、[权限矩阵](../reference/permission-matrix.md)。
