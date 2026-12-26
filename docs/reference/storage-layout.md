# 存储布局与格式

## Profile 目录

```text
<userData>/profiles/<sha256(profileId)>/
├── store-format               # conversation-v2\n
├── projects.json              # DurableStore v2：项目、目录授权、文件引用、草稿
├── ui-preferences.json        # 界面偏好与 revision
├── execution-settings.json    # 执行设置（PTC/浏览器/审批等）与 revision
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

模型 Provider 配置与加密密钥由模型服务在 Profile 目录下管理；受保护存储不可用时允许仅在内存保存 Key。模型凭据、插件、运行资源不全部包含在备份内。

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
- 损坏/部分写：DurableStore 冻结；显式恢复流程核对引用与 Blob；备份恢复写入隔离目录并保留待审查标记。
- 旧任务/草稿中的 `mode: 'fake' | 'real'` 字段保留兼容读取，不删除、不迁移；正式产品新建与保存不再写入该字段，加载旧草稿时清理 mode，旧 fake 任务只读保留（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。

## 备份范围

包含：项目/偏好/执行设置、Blob、图片对象与来源、会话日志、已发送输入/草稿中引用图片与必要来源记录。
不包含：模型凭据、可重建缓存、外部授权目录原始文件、插件缓存与插件数据目录（`plugins/` 单独保留，跨 Profile 不共享）。
