# 术语表

| 术语                         | 定义与不变量                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Profile                      | 本机数据与权限边界。由 host 启动参数 `--profile=<id>` 指定；目录为 `<userData>/profiles/<sha256(profileId)>`。Renderer 不能选择目录。 |
| Project                      | Profile 内的项目记录，持有目录授权、文件快照与权限（fileAccess / modelSend / browserAccess）。                                        |
| Session / Conversation       | 会话日志与对话视图。Session 由日志事实构成，Conversation 为带轮次与布局的投影；身份与 fork 边界在读取时重验。                         |
| Task                         | 一次可执行任务，持久 `TaskState` 含 phase、version、attempt、所有者、agent、children 与工具使用。                                     |
| Turn                         | 任务内一次模型/工具执行循环；一次任务可有多个 turn。                                                                                  |
| Attempt                      | 执行器尝试标识；与 version 一同拒绝陈旧执行器的状态写入。                                                                             |
| Revision                     | DurableStore 的乐观并发版本；提交必须匹配 expectedRevision，否则 `RevisionConflict`。                                                 |
| Version                      | DTO schema 字段版本（例如 LocalSnapshot version 1）或任务版本号；用于协议/迁移判别。                                                  |
| Scope                        | `{ scopeId, generation }` 身份对。scopeId 标识一次 Profile 存储实例，generation 标识一次 Runtime/存储重建。                           |
| Generation                   | 见 Scope；任何存储冻结/恢复或重建后变化，旧请求失效。                                                                                 |
| Receipt                      | 持久受理回执（例如日程投递、任务命令）；不等于下游执行结果。                                                                          |
| Checkpoint                   | 任务/运行探针的已确认持久快照；退出与恢复以最近确认快照为准。                                                                         |
| Approval                     | 操作级批准（`operation-approval` 等），展示完整命令与参数，由 main 原生确认完成。                                                     |
| Trusted Confirmation         | `kernel/policy/shared.ts` 定义的受信任确认请求；Renderer 只能请求，不能批准。                                                         |
| Guarded Operation            | `guardedProfileOperation` 流程：inspect → 可选确认 → 重新 inspect 比对 binding → commit。                                             |
| Primacy Runtime / Pi Runtime | 独立 utility process，执行模型与工具循环；通过受限协议请求 main 能力与确认。                                                          |
| DurableStore                 | 带 revision、原子写入、校验与写失败冻结回调的 JSON 持久化封装。                                                                       |
| Envelope                     | 磁盘格式的版本化编解码封装（`storage/envelope.ts`）。                                                                                 |
| Session Journal              | 追加式事实日志；索引可重建，未完成尾帧可恢复。                                                                                        |
| Slot / Actor Activation      | `pi-scheduler` / `actor-activations` 管理的执行并发槽位与运行代理。                                                                   |
| Unknown Pi Effects           | 任务中断或外部效果未确认的状态，进入 `requires_review`，禁止自动重放。                                                                |
| Adapter                      | `platform/` 适配器与领域 `*-ipc.ts` / `*-preload.ts` 边界文件；可调用组合根授权动作。                                                 |
| Composition Root             | `apps/desktop/src/app/`；唯一装配完整 `ProfileResources` 的地方。                                                                     |
| Test Harness                 | `apps/desktop/test/harness/` 构建到 `.harness/` 的独立测试入口与 preload；以 `testHarness` 标记启用窄 fake 测试能力，不进入正式产物。 |
| Domain Port / Facet          | `kernel/contracts/profile.ts` 中的窄接口（如 `WorkspaceResources`、`ModelChatResources`）；领域按需声明。                             |
