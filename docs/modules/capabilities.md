# 模块：capabilities

**责任范围**：Browser、Forge、MCP、Native、Speech、Web、Worktrees 等外部能力的服务、工具、设置、IPC 与进程边界。
**不拥有**：模型路由/任务控制（execution）、Profile 权限确认窗口（app）。

## 子域

| 子域      | 关键文件                                                                                                | 说明                                                                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| browser   | `browser-session.ts`、`browser-desktop.ts`、`browser-import.ts`                                         | 会话生命周期、动作、快照、交接、下载导入到授权目录；恢复不重放点击                                                                                                                               |
| forge     | `forge-service.ts`、`forge-github.ts`、`forge-cli.ts`                                                   | GitHub CLI 适配、PR 动作确认、轮询/错误分类                                                                                                                                                      |
| mcp       | `mcp-service.ts`、`mcp-settings.ts`、`mcp-transport.ts`                                                 | MCP 目录、传输、配置与密钥；启用/已有配置变更需确认                                                                                                                                              |
| native    | `native-service.ts`、`native-binding.ts`、`native-contracts.ts`、`native-runtime.ts`、`agent-desktop-*` | 原生应用观察、同意与系统权限；`agent-desktop` helper（拖拽输入由 `xa11y` 补底层）适配窗口/快照/动作，binding 负责会话级操作校验（见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)） |
| speech    | `speech-service.ts`、`speech-worker.ts`                                                                 | 本地语音资源准备与取消                                                                                                                                                                           |
| web       | `web-search.ts`、`web-search-own.ts`、`web-http.ts`、`web-settings.ts`、`opencode/`                     | OpenCode keyless 搜索链、通用自备搜索 API、受限抓取、配置确认（见 [ADR-0017](../adr/0017-open-web-search-and-custom-search-provider.md)）                                                        |
| worktrees | `worktree-service.ts`、`worktree-identity.ts`                                                           | Git worktree 身份校验与工具                                                                                                                                                                      |

## 端口与不变量

- 使用 `CapabilityResources`、`ProfileScopeResources`、`WorkspaceResources` 等 facet。
- 每次动作核验项目授权（如 browserAccess）、任务/子代理归属与 scope/generation。
- 外部命令输出有界；原生/外部动作经确认；失败错误只暴露安全文案。
- 搜索默认使用 OpenCode MIT keyless provider 链；填写自备搜索后优先自备，自备不可用或失败时自动降级免费搜索；自备支持 Anthropic Messages、OpenAI Responses、官方 provider Key 和自定义 HTTP，所有端点/Key 变更需确认。
- 进程都通过 `platform/process/process-host.ts` 管理，退出/取消有界。
- Windows ACL 沙箱使用 `@deepseek-ai/dsh-sandbox-windows-acl` 的受限 token/ACL API，经薄 runner 保留私有 temp、workspace ACE 复用、控制 FD 桥接与 Job 清理；read-only/workspace-write 语义见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)。

## 测试入口

`capability-authorization.test.ts`、`web-settings.test.ts`、`web-search-providers.test.ts`、`web-search-own.test.ts`、`resources.test.ts`、`resource-ipc.test.ts`、`broker-boundaries.test.ts`。

文档：[授权](../architecture/authorization.md)、[权限矩阵](../reference/permission-matrix.md)。
