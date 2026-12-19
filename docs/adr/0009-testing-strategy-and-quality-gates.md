# ADR-0009: 测试策略与质量门禁

- 状态：已接受
- 影响范围：全仓库脚本、CI、测试目录

## 背景

测试数量与真实路径覆盖已较完整，但缺少覆盖率基线、架构门禁、文档校验与统一的回归命令；巨型测试与隐式依赖会提高维护成本。

## 决策

- 保留 Node test（Desktop/Renderer 单元）、Vitest Browser（Renderer 交互）、真实 Electron 存储与工作台冒烟、打包审计的分层结构。
- 根脚本暴露统一门禁：`lint`、`typecheck`、`test`、`build`、`check:unused`、`check:architecture`、`check:comments`、`check:docs`、`check:maintainability`、`check:duplication`；CI 按成本分层（PR 快速门禁，发布流水线跑打包与平台矩阵）。
- `check:architecture` 使用零额外依赖的 TypeScript AST 脚本验证依赖方向、运行时循环与组合对象泄漏。
- `check:comments` 验证模块头、禁用注释、TODO 登记与公开契约注释基线；`check:docs` 验证文档必需文件、本地链接与 Mermaid 围栏配对。
- 新增回归测试优先真实实现与表驱动矩阵；不 mock 全局状态、不复制实现逻辑。
- 契约变更先补测试再改实现；机械搬迁与语义修改分开验证。

## 后果

- 正向：质量要求可执行、可复现，不依赖口头约定。
- 成本：新增代码需满足注释/文档/架构检查；豁免项必须登记原因与清理条件。
- 不变量：门禁必须在本地与 CI 使用同一命令与配置。

## 验证

`pnpm check:architecture`、`pnpm check:comments`、`pnpm check:docs`、`.github/workflows/delivery.yml`、`docs/architecture/testing.md`。
