# TwilightHarness

TwilightHarness 是一个以本机 Profile 为数据与权限边界的 Electron AI 工作台：文件、会话、工具执行与模型配置都留在本机，Renderer 只通过受校验的 preload 桥访问主进程能力。

## 快速入口

- 首次运行、离线探针与模拟会话：[docs/runbooks/development.md](docs/runbooks/development.md)
- 文档地图与阅读路线：[docs/README.md](docs/README.md)
- 架构总览与信任边界：[docs/architecture/overview.md](docs/architecture/overview.md)
- 权限矩阵与确认流程：[docs/reference/permission-matrix.md](docs/reference/permission-matrix.md)
- 数据布局、备份与恢复：[docs/reference/storage-layout.md](docs/reference/storage-layout.md)
- 术语表：[docs/reference/glossary.md](docs/reference/glossary.md)
- 构建、打包与发布：[docs/runbooks/build-and-package.md](docs/runbooks/build-and-package.md)

## 常用验证

```bash
pnpm install --frozen-lockfile
pnpm --filter @workspace/renderer exec playwright install chromium
pnpm dev

pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm check:architecture
pnpm check:licenses
pnpm check:audit
pnpm test:coverage
pnpm check:patch-coverage
pnpm check:bundle-budget
```

额外质量门禁、Nightly 性能/变异命令与完整命令见 [AGENTS.md](AGENTS.md)、[docs/architecture/testing.md](docs/architecture/testing.md)、[性能预算](docs/architecture/performance.md)、[许可证策略](docs/reference/license-policy.md) 与 [依赖漏洞审计策略](docs/reference/audit-policy.md)。

## 关键约束

- `main` 持有 Profile 存储、权限策略、原生确认与执行控制；Renderer 不能自审批或自提权。
- 领域模块只依赖 `kernel/contracts` 的窄端口或自身消费方端口，不直接引用 `app/` 组合根；依赖方向与循环由 `pnpm check:architecture` 强制检查。
- 业务按 Profile、Revision 与 Runtime generation 隔离；旧 generation、跨 scope 与未确认写入都会被拒绝。
- 磁盘格式、备份语义与退出/恢复顺序属于行为不变量；修改前先读 [docs/architecture/storage-recovery.md](docs/architecture/storage-recovery.md) 与对应 ADR。
