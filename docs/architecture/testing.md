# 测试策略与质量门禁

## 分层

| 层                | 工具/入口                                  | 重点                                           |
| ----------------- | ------------------------------------------ | ---------------------------------------------- |
| Desktop 单元/集成 | `node --test test/*.test.ts`               | 状态机、权限策略、存储、日志、会话、任务运行时 |
| Renderer 单元     | `node --test test/*.test.ts`               | 状态模型、纯函数、controller                   |
| Renderer 浏览器   | `vitest run`（Playwright Chromium）        | 交互、可访问性、键盘/焦点、异步竞态            |
| 真实存储冒烟      | `pnpm test:storage`                        | Electron 持久化、崩溃恢复、退出重启            |
| 工作台冒烟        | `pnpm test:workbench`                      | 真实 Electron 工作台与多窗口                   |
| 打包审计          | `pnpm package:installer` / `audit-package` | 资源清单、哈希、原生依赖、冗余入口             |
| 架构/门禁         | `pnpm check:*`                             | 依赖方向、循环、重复度、注释、文档、未使用导出 |

## 确定性要求

- 测试默认不访问真实网络；live provider smoke 仅在显式凭据下手动/nightly 运行。
- 使用 fake clock/可控调度器替代真实等待；浏览器测试经 `settleBrowserTest` 等显式 flush。
- TypeScript 严格选项统一在 `packages/typescript-config/base.json`（含 `exactOptionalPropertyTypes`），各包不得关闭或降级。
- 禁止新增 React `act(...)` 告警与构建 warning；渲染日程交互测试已通过将异步预览 tick 包入 `act` 清理；desktop IPC 测试的 CJS 打包显式声明 `logOverride: { 'empty-import-meta': 'silent' }`，因为 worker-only `import.meta.url` 路径在 CJS 测试 bundle 中不可达，相关 eslint/build 告警不得新增。
- 测试文件按生产模块或权限域定位；大测试拆为表驱动矩阵与共享 fixture builder。

## 覆盖率与变异

Node 24 支持内置覆盖率门槛，当前 Desktop 基线为：

```bash
pnpm test:coverage
# 等价于 node --test --experimental-test-coverage --test-coverage-lines=65 \
#   --test-coverage-branches=60 --test-coverage-functions=60 test/*.test.ts
```

`test:coverage` 已接入 CI 快速门禁，门槛按基线只升不降。领域/纯逻辑/状态机最终目标：≥95% 行、≥90% 分支；核心模块与新增逻辑应按模块补测试（当前全量基线约 73% 行 / 72% 分支 / 66% 函数，门禁下限 65 / 60 / 60，以最近一次 `pnpm test:coverage` 输出为准），安全判定与存储格式关键分支要求 100% 覆盖。后续接入 StrykerJS 后，关键模块变异分数目标 ≥80%（安全策略 ≥90%）。

## 属性测试与可访问性

使用 `fast-check`（devDependency，按目录声明）覆盖：

- `packages/shared/test/properties.test.ts`：canonical JSON 确定性/往返、DTO schema 往返与未知字段拒绝、周期日程 occurrence 网格与严格推进。
- `apps/desktop/test/properties.test.ts`：路径 containment 防逃逸、任务 version/attempt 陈旧写入拒绝、暂停转移幂等。

Renderer 浏览器测试使用 `axe-core` 对主工作台导航壳执行 WCAG A/AA 自动检查（`test/browser/accessibility.test.tsx`），并对侧栏焦点陷阱、inert、键盘快捷键做浏览器断言。

## 门禁命令

根目录执行顺序：`pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`；CI 快速门禁追加 `pnpm check:unused`、`pnpm check:architecture`、`pnpm check:comments`、`pnpm check:docs`、`pnpm check:maintainability`、`pnpm check:duplication`、`pnpm test:coverage`，随后运行 `pnpm test`、`pnpm build`、`pnpm test:storage`、`pnpm test:workbench`。发布流水线追加 `pnpm package:installer` 与平台打包审计。

`pnpm check:docs` 校验必需文档、本地链接、本地锚点、`§x.y` 章节引用与 Mermaid 围栏；`pnpm check:comments` 校验模块头/公开 JSDoc/禁用注释/TODO 登记；`pnpm check:maintainability` 以文件 300 行、函数 60 行、近似复杂度 15 为门槛并登记可移除豁免（当前 0 文件 / 0 函数豁免）；`pnpm check:duplication` 预算 3%（当前 0 候选块）。

ADR：[ADR-0009](../adr/0009-testing-strategy-and-quality-gates.md)。
