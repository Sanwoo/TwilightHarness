# 发布检查清单

## 变更前

- [ ] 涉及信任边界、存储格式、IPC、生命周期、测试策略或打包的变更已新增/更新 ADR。
- [ ] 术语与模块文档（`docs/modules/`、`docs/reference/`）同步。
- [ ] 权限矩阵或错误目录受影响条目已更新。

## 本地门禁

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm build`
- [ ] `pnpm check:unused`
- [ ] `pnpm check:architecture`
- [ ] `pnpm check:comments`
- [ ] `pnpm check:docs`
- [ ] `pnpm check:licenses`
- [ ] `pnpm check:audit`（需要网络访问 pnpm registry/advisory；策略见 `docs/reference/audit-policy.md`）
- [ ] `pnpm check:maintainability`
- [ ] `pnpm check:duplication`
- [ ] `pnpm test:scripts`
- [ ] `pnpm test:coverage`
- [ ] `pnpm check:bundle-budget`（先 `pnpm build`）
- [ ] `pnpm test:storage`
- [ ] `pnpm test:workbench`（默认运行 B01–B05；可用 `--scenario` 单独调试）
- [ ] `pnpm test:perf`（发布前/手动，先 `pnpm build`）
- [ ] `pnpm test:mutation`（发布前/手动，先构建 shared）

## 发布前

- [ ] CI `quality` 通过；PR 上三平台 `test` 矩阵通过且 `package` 按事件条件跳过。
- [ ] `pnpm package:installer` 通过并运行 `auditPackage`。
- [ ] PR 上三平台 `test` 矩阵通过（Linux 含 `test:coverage`/`test:storage`/`test:workbench`，macOS/Windows 跑 `pnpm test`）；`master` push 或 `workflow_dispatch` 下，三平台 `test` 矩阵（`pnpm test`、`pnpm test:storage`、`pnpm test:workbench`）全部通过后才触发三平台 `package` 矩阵并全部成功；Windows 沙箱测试在 `pnpm test` 中实际通过（非 skip）；Linux 冒烟使用 `xvfb-run -a`；Ubuntu 工作区覆盖率基线通过且报告已上传。
- [ ] 三平台 `sbom-*.cdx.json`（CycloneDX SBOM，扫描源码与锁文件）已生成并随制品上传/归档。
- [ ] `pnpm check:licenses` 通过；新增许可证例外已评审并在 `scripts/license-policy.json` 登记 `reason` 与 `cleanup`。
- [ ] `actions/dependency-review-action`、gitleaks 在 PR 通过；`pnpm check:audit` 与 CodeQL 在 push master、定时/手动任务通过；所有 audit allowlist 条目均包含 `advisory/package/reason/reviewBy` 且未过期。
- [ ] 发布前手动运行 `pnpm test:perf` 与 `pnpm test:mutation` 达标（关键模块变异分数 ≥80%，安全策略目标 ≥90%）；阈值调整已在 PR 记录原因。
- [ ] 依赖更新 PR 已处理且 Actions 仍固定 commit SHA（当前唯一默认使用 Dependabot；切到 Renovate 前先移除 `.github/dependabot.yml`）。
- [ ] 交付清单与安装包为当前 commit 产物；未签名说明已记录。
- [ ] 无新增 `eslint-disable`、`@ts-ignore`、`any`、未登记 TODO/FIXME。
- [ ] 无 React `act(...)` 告警、构建 warning 或 flaky 重跑。
- [ ] 按 `docs/runbooks/development.md` 走通本地链路确认（Runtime 已就绪；普通界面无离线/本地探针入口）→ 模型引导 → 权限确认 → 历史分页 → 崩溃恢复 → 退出重启；内部 probe IPC/store 仅用于自动化测试与内部排障（`runtime-probe-store.test.ts` 与 IPC/契约测试）；确认正式界面无模拟文案/选择器且 `.harness` 未进入安装包。

## 失败处理

- 打包审计失败：按错误定位打包清单/资源哈希/平台目标，不绕过审计。
- 门禁变慢：优先使用 Turbo 缓存与按变更筛选；慢速 E2E/打包矩阵留在 master/发布或手动触发，不能静默移除。
