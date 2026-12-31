# 文档地图

文档按主题合并，按“决策 → 架构与模块 → 参考 → 操作”组织。新人建议按以下顺序阅读：

1. [架构总览与进程模型](architecture/overview.md) 与 [术语表](reference/glossary.md)：建立进程、信任边界、目录与核心概念认知。
2. [授权、确认与权限矩阵](architecture/authorization.md)：理解确认链路、guarded operation 与操作权限速查。
3. [生命周期、任务执行与状态机](architecture/lifecycle.md)：理解应用/Profile 生命周期、任务状态、取消、重试与恢复。
4. [存储、恢复与历史分页](architecture/storage.md)：理解磁盘布局、格式、备份、项目删除与历史读取边界。
5. [测试策略、质量门禁与性能预算](architecture/testing.md)：理解验证分层、CI 门禁与性能基线。
6. 模块职责与端口：[桌面运行时](modules/desktop-runtime.md)、[工作台](modules/workbench.md)、[自动化与扩展](modules/automation-extensions.md)。
7. [错误、诊断与供应链策略](reference/policies-and-diagnostics.md)：理解错误分类、本地诊断、许可证与漏洞审计约束。
8. 运行手册：[开发与故障排查](runbooks/development.md)、[构建、打包与发布](runbooks/release.md)。

## 目录

- `architecture/`：跨模块流程、状态机、存储与测试/性能约束。
- `modules/`：顶层领域的职责、端口、数据、不变量与测试入口。
- `reference/`：术语与错误/诊断/供应链策略。
- `runbooks/`：本地开发与排障、构建打包与发布检查。
- `adr/`：按主题去重合并后的关键架构决策与不可破坏的约束，每篇记录合并来源。

修改涉及信任边界、存储格式、IPC 协议、生命周期、测试策略或打包时，必须同步新增或更新 ADR。
