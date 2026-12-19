# 文档地图

本目录按“决策 → 结构 → 边界 → 操作”组织。新人建议按以下顺序阅读：

1. [架构总览](architecture/overview.md) 与 [进程模型](architecture/process-model.md)：先建立进程、信任边界和目录认知。
2. [术语表](reference/glossary.md)：统一 Profile、Session、Task、Revision、Generation 等核心词。
3. [权限矩阵](reference/permission-matrix.md) 与 [授权流程](architecture/authorization.md)：理解确认链路与 guarded operation。
4. [生命周期状态机](architecture/profile-lifecycle.md) 与 [任务执行](architecture/task-execution.md)：理解状态、取消、重试与恢复。
5. [存储与恢复](architecture/storage-recovery.md)、[历史游标](architecture/history-pagination.md)：理解数据格式与读取边界。
6. [Renderer 状态](architecture/renderer-state.md)、[测试策略](architecture/testing.md) 与 [性能预算](architecture/performance.md)：理解界面数据流、验证方式与性能基线。
7. [诊断字段](reference/diagnostics.md)、[许可证策略](reference/license-policy.md) 与 [依赖漏洞审计策略](reference/audit-policy.md)：理解本地可观测性与供应链约束。
8. [运行手册](runbooks/development.md)：按步骤完成本地端到端验收。

## 目录

- `architecture/`：跨模块流程、状态机与数据流。
- `adr/`：关键架构决策与不可破坏的约束。
- `modules/`：每个顶层领域的职责、端口、数据、不变量与测试入口。
- `reference/`：术语、错误目录、权限矩阵、状态机索引、存储布局。
- `runbooks/`：开发、构建打包、发布检查与故障排查。

修改涉及信任边界、存储格式、IPC 协议、生命周期、测试策略或打包时，必须同步新增或更新 ADR。
