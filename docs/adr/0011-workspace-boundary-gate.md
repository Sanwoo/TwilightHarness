# ADR-0011: 全工作区架构边界门禁

- 状态：已接受
- 影响范围：`scripts/check-architecture.mjs`、`apps/desktop/src/**`、`apps/renderer/src/**`、`packages/shared/src/**`、`packages/ui/src/**`

## 背景

原 `check:architecture` 只扫描 `apps/desktop/src` 的相对导入与 Desktop 分层规则；Renderer、Shared、UI 的跨包边界、浏览器隔离、桥访问收敛和全仓运行时循环没有可执行检查，依赖文档约束容易漂移。

## 决策

- 将 `scripts/check-architecture.mjs` 扩展为全仓规则引擎，覆盖四个源码根：desktop、renderer、shared、ui；保留并继续执行 Desktop 原有分层、kernel type-only、`ProfileResources` 泄漏与循环规则。
- 通用规则：
  - 相对导入不得跨越所属 workspace 源码根；跨 workspace 必须走 `@workspace/*` 声明的公开 subpath exports，禁止 root barrel 与未声明 workspace 依赖。
  - 外部依赖必须声明在所属 workspace 的 `dependencies`（仅类型导入允许 `devDependencies` / 对应 `@types/*` 类型包）；`node:*` 与 `electron` 仅允许 Desktop。
  - Renderer 仅 `apps/renderer/src/app/clients/desktop-bridge.ts` 可访问 `window.harness`（TypeScript AST 检查属性/元素访问，不误伤注释与字符串）；`@/` 别名仅 Renderer 使用。
  - 所有四个源码根参与运行时依赖循环检测（type-only 导入忽略；解析相对路径、Renderer `@/` 别名与 workspace 公开 exports）。
- 门禁使用现有 TypeScript 依赖（零新增工具依赖），并配有独立 fixture 测试 `scripts/test/check-architecture.test.mjs`，覆盖合法通过、违规失败、注释/字符串不误报与循环检测。
- 不引入临时违规豁免；若未来必须豁免，仅接受登记原因、清理条件的 allowlist，并禁止过期条目。

## 后果

- 正向：架构边界成为可执行门禁；未声明依赖、深层跨包导入、Renderer 直接读取桥或引入 Node/Electron 会在 CI 失败。
- 成本：新增跨包导入或 workspace 依赖需同步 manifest 与公开 exports；脚本改动需同步 fixture 测试。
- 不变量：`pnpm check:architecture`、`pnpm test:scripts` 必须在本地与 CI 通过；本地与 CI 使用同一脚本与配置。

## 验证

`pnpm check:architecture`、`pnpm test:scripts`、`docs/architecture/overview.md`。
