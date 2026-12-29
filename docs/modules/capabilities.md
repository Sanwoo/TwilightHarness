# 模块：capabilities

**责任范围**：Browser、Forge、MCP、Native、Speech、Web、Worktrees 等外部能力的服务、工具、设置、IPC 与进程边界。
**不拥有**：模型路由/任务控制（execution）、Profile 权限确认窗口（app）。

## 子域

| 子域      | 关键文件                                                                                                | 说明                                                                                                                                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| browser   | `browser-session.ts`、`browser-desktop.ts`、`browser-import.ts`                                         | 会话生命周期、动作、快照、交接、下载导入到授权目录；恢复不重放点击                                                                                                                                                                                                                                                                 |
| forge     | `forge-service.ts`、`forge-github.ts`、`forge-cli.ts`                                                   | GitHub CLI 适配、PR 动作确认、轮询/错误分类                                                                                                                                                                                                                                                                                        |
| mcp       | `mcp-service.ts`、`mcp-settings.ts`、`mcp-transport.ts`、`mcp-oauth.ts`                                 | MCP 目录、传输（streamable-http/stdio）、配置与密钥；OAuth 授权码+PKCE/发现/DCR/CIMD 与并发刷新 single-flight；启用/已有配置变更需确认；active/ready/open generation 的 `onNotification` 契约仅转发受大小限制的通知，dispose/close 清空监听并隔离监听异常                                                                          |
| process   | `scheduled-command.ts`、`scheduled-script.ts`、`scheduled-process-error.ts`                             | 日程固定 Shell 命令与受监督 Node 脚本执行，经 ProcessHost 参数/沙箱/超时/guard 轮询，输出有界且错误统一脱敏（见 [ADR-0033](../adr/0033-schedule-policy-and-command-automation.md)、[ADR-0034](../adr/0034-schedule-script-and-event-actions.md)）                                                                                  |
| native    | `native-service.ts`、`native-binding.ts`、`native-contracts.ts`、`native-runtime.ts`、`agent-desktop-*` | 原生应用发现、观察、截图与操作，仅依赖 macOS 辅助功能/屏幕录制系统权限（无逐应用白名单，见 [ADR-0039](../adr/0039-native-control-system-permissions-only.md)）；`agent-desktop` helper（拖拽输入由 `xa11y` 补底层）适配窗口/快照/动作，binding 负责会话级操作校验（见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)） |
| speech    | `speech-service.ts`、`speech-worker.ts`                                                                 | 本地语音资源准备与取消                                                                                                                                                                                                                                                                                                             |
| web       | `web-search.ts`、`web-search-own.ts`、`web-http.ts`、`web-settings.ts`、`opencode/`                     | OpenCode keyless 搜索链、通用自备搜索 API、受限抓取、配置确认（见 [ADR-0017](../adr/0017-open-web-search-and-custom-search-provider.md)）                                                                                                                                                                                          |
| worktrees | `worktree-service.ts`、`worktree-identity.ts`                                                           | Git worktree 身份校验与工具                                                                                                                                                                                                                                                                                                        |

## 端口与不变量

- 使用 `CapabilityResources`、`ProfileScopeResources`、`WorkspaceResources` 等 facet。
- 每次动作核验项目授权（如 browserAccess）、任务/子代理归属与 scope/generation。
- 外部命令输出有界；原生/外部动作与系统权限请求经确认或系统授权校验；失败错误只暴露安全文案。
- 搜索默认使用 OpenCode MIT keyless provider 链；填写自备搜索后优先自备，自备不可用或失败时自动降级免费搜索；自备支持 Anthropic Messages、OpenAI Responses、官方 provider Key 和自定义 HTTP，所有端点/Key 变更需确认。
- 进程都通过 `platform/process/process-host.ts` 管理，退出/取消有界。
- Windows ACL 沙箱使用 `@deepseek-ai/dsh-sandbox-windows-acl` 的受限 token/ACL API，经薄 runner 保留私有 temp、workspace ACE 复用、控制 FD 桥接与 Job 清理；read-only/workspace-write 语义见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)。

## 测试入口

`capability-authorization.test.ts`、`native-service.test.ts`、`mcp-notifications.test.ts`、`mcp-concurrency.test.ts`、`mcp-oauth.test.ts`、`mcp-settings.test.ts`、`web-settings.test.ts`、`web-search-providers.test.ts`、`web-search-own.test.ts`、`scheduled-command.test.ts`、`scheduled-script.test.ts`、`resources.test.ts`、`resource-ipc.test.ts`、`broker-boundaries.test.ts`。

文档：[授权](../architecture/authorization.md)、[权限矩阵](../reference/permission-matrix.md)。
