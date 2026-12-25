# 仓库协作与编码规范

本仓库为通用 Turborepo 基础框架，不预设业务规则。以现有代码、配置和脚本为准。

## 工作原则

- 修改前先阅读相关代码、配置和测试，优先复用已有实现与约定。
- 只修改任务必要范围，不擅自扩展需求、重构、升级依赖或生成额外文档。
- 拒绝过度设计和防御性编程。对极低概率的边界、并发或兼容问题，先说明具体风险、发生可能性和复杂度成本，经用户确认后再实现；必要的安全与数据完整性保障除外。
- 优先选择最简单且正确的实现，兼顾用户体验、开发维护性和 Agent 可理解性，不破坏现有功能及对外契约。
- 不覆盖用户已有修改；新增生产依赖、重大架构变更或执行破坏性操作前须征得同意。

## Monorepo 规范

- 使用 pnpm 和 Turborepo，以实际工作区配置为准，不臆造命令或包名。
- 保留应用目录名和 package name，各应用独立构建、运行与部署，禁止直接引用其他应用源码。
- 跨项目共享逻辑和类型放入 `packages/shared`，共享 UI 组件放入 `packages/ui`；不提前抽象或拆分新包。
- 通过公开入口引用共享包，避免跨包深层导入；修改共享代码时验证受影响的应用。
- 不直接编辑生成文件，应修改源文件并使用现有生成流程。

## 代码规范

- 除 `packages/ui` 内的组件代码外，TS、TSX、JS 优先使用箭头函数；仅在构造器、生成器、动态 `this` 或框架要求时使用 `function`。
- 函数输入输出类型必须明确；公开 API 显式声明类型，内部优先类型推断，避免 `any`、冗余标注和不必要的类型断言。
- 外部数据在所属信任边界校验一次，内部依靠类型系统流转，不重复防御性校验；授权按实际操作执行。
- 简单逻辑就近内联，禁止提前提取单次使用的 helper；仅在确有复用、明确语义或显著降低复杂度时拆分。
- 复杂函数保持主流程清晰，必要时将辅助函数放在主函数下方或调用点附近，避免多层封装。
- 优先 `const`、早返回和三元表达式，减少不必要的 `else`、临时变量、解构和重新赋值。
- 数组操作优先 `map`、`filter`、`flatMap` 而非 `for` 循环；`filter` 需要类型收窄时使用类型守卫。
- 避免导入别名和 `import * as Foo`；需要命名空间时优先导入模块自身导出的命名空间。
- 启动敏感或按需执行的路径中，必要时使用动态 `import()` 延迟加载重型模块，避免无依据的提前优化。
- 非必要不使用 `try/catch`，仅在能够恢复、转换错误或补充必要上下文时捕获异常。
- 注释只解释非显而易见的意图、约束和行为；公开 API 按需说明契约，避免重复描述代码。
- 遵循现有 TypeScript、ESLint 和格式化配置，保持代码风格一致。

## UI 与交互

- 界面保持简洁，删除冗余标语、说明和装饰性标签，优先通过布局和视觉层级表达信息。
- 保留必要的状态反馈、操作提示和可访问性信息，确保交互清晰一致、不发生功能回归。

## 测试与交付

- 测试真实实现和关键行为，优先补充必要的回归测试；避免滥用 Mock、修改全局状态、复制实现逻辑或堆砌无意义的测试。
- 开发阶段优先运行受影响工作区的检查，涉及共享包时验证相关依赖方。
- 代码交付前从仓库根目录依次执行：
  1. `pnpm lint`
  2. `pnpm typecheck`
  3. `pnpm test`
  4. `pnpm build`
- 质量门禁：PR 必跑 `pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm check:bundle-budget`、三平台 `test`（Linux 以 `test:coverage` 替代）与 Linux `test:storage`/`test:workbench`；push 到 `master` 或 `workflow_dispatch` 追加三平台 `test:storage`/`test:workbench`；`check:docs`、`check:licenses`、`test:scripts` 按变更路径触发；`check:unused`、`check:comments`、`check:maintainability`、`check:duplication`、`pnpm test:perf`、`pnpm test:mutation` 保留为本地/发布前手动检查；文档入口见 [docs/README.md](docs/README.md)，测试与门禁说明见 [docs/architecture/testing.md](docs/architecture/testing.md)、[性能预算](docs/architecture/performance.md)、[许可证策略](docs/reference/license-policy.md) 与 [依赖漏洞审计策略](docs/reference/audit-policy.md)。新增 `eslint-disable` 等豁免必须在 `scripts/comment-allowlist.json` 登记原因与清理条件，不得用禁用手段绕过新门禁。
- 涉及信任边界、存储格式、IPC、生命周期、测试策略或打包的改动必须同步新增/更新 ADR（模板见 `docs/adr/0000-template.md`）与受影响模块文档。
- 纯文档修改或只读任务可跳过不适用的检查；未执行或失败的检查须如实说明。
- 交付前检查最终 Diff，移除无关修改、调试代码和临时文件；未经要求不得提交或推送 Git 改动。
- 最终回复简要说明改动、验证结果及遗留问题，不生成额外总结文件。
