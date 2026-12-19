# ADR-0010: 打包、运行时资源与供应链

- 状态：已接受
- 影响范围：`apps/desktop/scripts/`、`platform/primary-runtime/`、`.github/workflows/delivery.yml`

## 背景

安装包必须只包含受信任入口与匹配平台/架构的原生资源；主运行时、浏览器、原生依赖与受信任技能按字节校验，不能在平台上漂移。

## 决策

- 平台/架构元数据集中在 `packaging-platforms.ts` 与 `packaged-dependencies.ts`；打包与审计共用。
- `package.ts` 在打包后必须运行 `auditPackage(root)`；发布 CI 以安装包/审计产物为必需项。
- 主运行时按 manifest 固定版本与 SHA-256，ASAR 内保存外部 payload 哈希清单。
- 受信任技能按字节计算摘要，`.gitattributes` 固定 LF 检出；打包审计验证 public 图标与 renderer 图标一致。
- 移除的旧入口（retired service）不得出现在产物；冗余 worker 入口禁止打包。
- 发布工作流覆盖 macOS / Windows / Linux 矩阵；打包前安装所需 Playwright 浏览器并验证平台冒烟。

## 不做什么

不引入签名证书自动发现；发布为未签名交付物，签名策略另行立项。

## 后果

- 正向：打包漂移在发布前失败；供应链可追溯。
- 成本：新增原生依赖需同步打包配置、审计清单与平台矩阵。
- 不变量：生产产物必须存在 `dist/main.js`、`preload.cjs`、runtime 锁与供应链清单；不得泄漏 retired 服务。

## 验证

`pnpm package:installer`、`apps/desktop/scripts/audit-package.ts`、`.github/workflows/delivery.yml`。
