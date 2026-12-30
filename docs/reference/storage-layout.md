# 存储布局与格式

## Profile 目录

```text
<userData>/profiles/<sha256(profileId)>/
├── store-format               # conversation-v2\n
├── projects.json              # DurableStore v2：项目、目录授权、文件引用、草稿
├── ui-preferences.json        # 界面偏好与 revision
├── execution-settings.json    # 执行设置（PTC/浏览器/审批等）与 revision
├── models.json                # 模型 Provider 配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
├── web-search.json            # 网页检索配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
├── mcp-settings.json          # MCP 手动/插件配置、秘密引用密文与 OAuth 令牌/客户端/端点元数据（DurableStore v1；手动与插件服务器分区；手动 OAuth wrapper 绑定 serverName+URL+OAuth 配置身份，删除/身份变化自动清理 refs；受保护存储不可用时秘密/令牌仅在 Profile 内存）
├── schedules.json             # 日程、目标、策略、command/script、MCP 事件触发器与最近运行摘要（DurableStore v1；旧 sessionId 兼容归一化）
├── schedule-history.json      # 独立运行历史/收件箱/worktree 清理状态与 command/script 有界输出（DurableStore v1；最新 5000 条且 ≤12 MiB 记录字节预算）
├── automation-api.json        # 本机触发接口设置、tokenHint 与 OS 加密 token 密文（DurableStore v1；不进入备份）
├── artifacts/<projectId>/     # 不可变内容 Blob；.partial 启动清理
├── attachments/v1/
│   ├── objects/               # 规范化图片，按哈希寻址
│   └── sources/               # 图片来源记录
├── sessions-v2/
│   ├── storage.json           # 日志/索引元数据
│   ├── *.jsonl / 日志分片     # 会话事实日志
│   └── ...                    # 可重建索引
├── plugins/
│   ├── manager.json           # DurableStore v1 envelope：v2 插件记录、收据、marketplaces 名称→根目录绑定（最多 32 项）、hookDiagnostics（最多 64 条）与保留凭据归属
│   ├── cache/.staging/        # 原子写入临时目录；启动清理
│   ├── cache/git/.staging/    # Git 克隆临时目录；启动清理
│   ├── cache/git/<urlHash>/<commitSha>/  # 本地 marketplace Git 条目解析缓存（禁用 hooks/LFS/子模块）
│   ├── cache/<marketplace>/<name>/<version|unversioned>/<digest16>/  # 不可变 Agent Plugins 包快照（版本段仅保留安全字符，纯点号/前导点号被下划线替换；打开与安装/更新/移除后清理无记录引用的孤儿快照）
│   └── data/<hash(pluginId)>/ # PLUGIN_DATA 可写目录（卸载默认保留）
└── cache/                     # 可重建缓存（attachments/request-images、search-output 等）
```

## 模型凭据与外部服务

模型 Provider 配置与 API Key 均由模型服务保存在 Profile 目录的 `models.json`（DurableStore v1）：Provider 记录使用显式 `key: string | null` 明文保存 API Key，支持重启后保留；编辑留空保留已有 Key，删除 Provider 清除对应 Key。文件以 `0600` 权限写入、Profile 目录保持 `0700`；Renderer 视图只返回 `hasKey`，不返回明文 Key，Dialog 字段不再额外显示明文提示；旧 `encrypted` 密文不尝试解密，归一化时删除并将缺失 Key 置 `null`，需用户重新输入保存（见 [ADR-0038](../adr/0038-model-key-storage-without-session-toggle.md)）。Web 搜索配置与 API Key 由 Web 搜索服务保存在 Profile 目录的 `web-search.json`（DurableStore v1）：状态使用显式 `key: string | null` 明文保存搜索 API Key，同一绑定编辑留空保留已有 Key，显式撤销或 provider/endpoint/binding 变化且无新 Key 时清除旧 Key；`keyless` 不需要 Key；Renderer 视图只返回 `hasKey`。旧 DeepSeek Messages 配置仍迁移为 `anthropic-messages`；旧 `encrypted` 密文不尝试解密，归一化时删除并将缺失 Key 置 `null`，首次确认写入清理旧字段（见 [ADR-0045](../adr/0045-web-search-plaintext-key-and-settings-simplification.md)）。本机触发接口 token 同样优先使用受保护存储加密保存在 `automation-api.json`（该 store 仅保存 `{revision, settings:{enabled,port}, tokenEncrypted, tokenHint}`（旧数据残留 manageSchedules 读取归一化剥离、首次确认写入清理），不保存明文 token），不可用时仅当前 Profile 内存保存（`tokenEncrypted=null`，不落盘）；`rotate` 替换新 token 并清除旧密文/hint，`disable` 清除 token/密文/hint；新建 Profile 或从备份恢复后默认 disabled/无 token，重新打开已有受保护 Profile（reload）保留配置/密文，protected 存储可用时可恢复监听。本机触发接口设置与 token、模型配置与明文 API Key（`models.json`）、网页检索配置与明文 API Key（`web-search.json`）、插件缓存/数据与运行资源不进入 profile 备份（见下方备份范围）。

## 格式登记

| 常量                      | 值                  | 位置                        |
| ------------------------- | ------------------- | --------------------------- |
| `PROFILE_FORMAT`          | `conversation-v2\n` | `storage/storage-format.ts` |
| `RETIRED_PROFILE_FORMATS` | `conversation-v1\n` | 同上                        |
| `BACKUP_FORMAT`           | `5`                 | 同上                        |
| `DURABLE_STORE_VERSION`   | `1`                 | 同上                        |

## 启动与兼容

- 旧 `conversation-v1` 归档为同级 `*.conversation-v1-backup-<timestamp>` 后重新初始化。
- 未知格式或缺少 marker 的已有目录：保留原文件并报错提示路径，不自动删除。
- 损坏/部分写：DurableStore 冻结；显式恢复流程核对引用与 Blob；备份恢复写入隔离目录并保留待审查标记。旧备份若没有 `schedule-history.json` 可正常恢复为空历史。`automation-api.json` 不进入备份，verify 不含设置与 token 且仍通过；新建 Profile 或恢复后默认 disabled/无 token，重新打开已有受保护 Profile（reload）保留配置/密文（protected 存储可用时可恢复监听）。
- 旧任务/草稿中的 `mode: 'fake' | 'real'` 字段保留兼容读取，不删除、不迁移；正式产品新建与保存不再写入该字段，加载旧草稿时清理 mode，旧 fake 任务只读保留（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 旧 `ui-preferences.json` 中的已退役 `density` 字段在打开和备份校验时归一化忽略，其他字段保留；首次确认保存后不再写入该字段（见 [ADR-0041](../adr/0041-remove-compact-layout-toggle.md)）。

## 项目删除

- 永久删除项目最终移除 `projects.json` 中对应项目行（revision 递增一次），并在此之前按顺序清理项目全部会话（含 tombstone/orphan）、全部项目 Journal session（含 actor/intent/fork:seed 等无 metadata projectId 条目；最终做完整归属校验防止备份 actor/task/chat ownership mismatch）、任务、Job/Workflow/任务 Journal、`schedules.json` 任务/事件触发器与 `schedule-history.json` 历史（两者各一次按项目提交）、`ui-preferences.json` 中按 projectId/会话残留的 reading/resources 行与 `artifacts/<projectId>/`（已知 blob 与目录内 orphan/partial）；项目删除会清理 actor/intent/fork 等残留并在移除项目行前做完整归属校验，因此后续备份 ownership 校验不会因已删项目失败。
- 项目行最后移除以支持中途失败重试；磁盘上的项目文件夹不受影响，其他项目数据与 `attachments/v1/` 均不删除。图片对象/来源收据为 profile-wide 内容寻址去重数据：未被剩余数据引用的对象可能作为磁盘残余保留，但不被剩余项目引用且不进入后续备份。详见 [ADR-0035](../adr/0035-project-deletion-lifecycle.md)。

## 备份范围

包含：项目/偏好/执行设置、`schedules.json`、`schedule-history.json`（校验 projectId 属于当前项目集合）、Blob、图片对象与来源、会话日志、已发送输入/草稿中引用图片与必要来源记录（项目删除后仅包含剩余项目及其仍引用图片）。
不包含：模型配置与明文 API Key（`models.json`）、网页检索配置与明文 API Key（`web-search.json`）、本机触发接口设置与 token（`automation-api.json`）、可重建缓存、外部授权目录原始文件、插件缓存与插件数据目录（`plugins/` 单独保留，跨 Profile 不共享）。
