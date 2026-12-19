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
- [ ] `pnpm check:maintainability`
- [ ] `pnpm check:duplication`（若已接入）
- [ ] `pnpm test:storage`
- [ ] `pnpm test:workbench`

## 发布前

- [ ] `pnpm package:installer` 通过并运行 `auditPackage`。
- [ ] 跨平台矩阵（macOS/Windows/Linux）全部成功；Windows 沙箱测试通过。
- [ ] 交付清单与安装包为当前 commit 产物；未签名说明已记录。
- [ ] 无新增 `eslint-disable`、`@ts-ignore`、`any`、未登记 TODO/FIXME。
- [ ] 无 React `act(...)` 告警、构建 warning 或 flaky 重跑。
- [ ] 按 `docs/runbooks/development.md` 走通离线探针 → 模拟会话 → 权限确认 → 历史分页 → 崩溃恢复 → 退出重启。

## 失败处理

- 打包审计失败：按错误定位打包清单/资源哈希/平台目标，不绕过审计。
- 门禁变慢：优先使用 Turbo 缓存与按变更筛选；慢速 E2E/打包矩阵留在发布或 nightly，不能静默移除。
