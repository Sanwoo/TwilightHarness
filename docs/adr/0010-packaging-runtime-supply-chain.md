# ADR-0010: 打包、运行时资源与供应链

- 状态：已接受；PR 漏洞审计去重方式部分已被 [ADR-0027](0027-trim-ci-and-nightly-jobs.md) 取代
- 影响范围：`apps/desktop/scripts/`、`platform/primary-runtime/`、`.github/workflows/`、`scripts/license-policy.json`、`docs/reference/license-policy.md`

## 背景

安装包必须只包含受信任入口与匹配平台/架构的原生资源；主运行时、浏览器、原生依赖与受信任技能按字节校验，不能在平台上漂移。供应链风险还包括依赖漏洞、许可证、Actions 引用漂移与缺少可追溯的 SBOM。

## 决策

- 平台/架构元数据集中在 `packaging-platforms.ts` 与 `packaged-dependencies.ts`；打包与审计共用。
- `package.ts` 在打包后必须运行 `auditPackage(root)`；发布 CI 以安装包/审计产物为必需项。
- 主运行时按 manifest 固定版本与 SHA-256，ASAR 内保存外部 payload 哈希清单。
- 受信任技能按字节计算摘要，`.gitattributes` 固定 LF 检出；打包审计验证 public 图标与 renderer 图标一致。
- 移除的旧入口（retired service）不得出现在产物；冗余 worker 入口禁止打包；独立测试 Harness（`.harness/` 或 `dist/` 下的 `test-harness` 入口）不得进入安装包或 ASAR（见 [ADR-0014](0014-formal-model-only-and-test-harness.md)）。
- 发布工作流覆盖 macOS / Windows / Linux 矩阵，并在发布产物中附带 CycloneDX SBOM（根目录 `sbom-*.cdx.json`）；打包 job 仅在三平台完整测试矩阵全部通过后运行（PR 事件跳过，见 [ADR-0021](0021-three-platform-ci-test-matrix.md)），打包前安装所需 Playwright 浏览器并保留 `auditPackage` 审计。
- 不引入签名证书自动发现；发布为未签名交付物，签名策略另行立项。
- preload 由 `build-preload.ts` 以 esbuild 打包为单文件 CJS，并开启 `minify` 与 `keepNames`：压缩桥接样板体积，同时保留函数/类名以避免依赖名称反射的行为变化；产物仍受 `audit-package` 的 `preload.cjs` 存在性校验约束。
- 所有第三方 GitHub Actions 固定到完整 commit SHA；`.github/dependabot.yml` 维护 Actions 与依赖升级（不自动合并 major 升级）；如切换 Renovate 必须先移除 Dependabot 配置。

## 供应链安全门禁

- 许可证：`scripts/check-licenses.mjs` 读取 `pnpm licenses list --json` 并按 `scripts/license-policy.json` 校验；宽松许可证允许，弱 copyleft 需登记策略，LGPL 原生二进制等仅允许明确包模式的复核例外，未知许可证或未复核 copyleft 直接失败。策略文档见 `docs/reference/license-policy.md`。
- PR 依赖审查：`actions/dependency-review-action` 拦截新增高危/严重漏洞与不合规许可证。
- 漏洞审计：PR 与 Nightly 执行 `pnpm check:audit`（包装 `pnpm audit --prod --json`），阻塞 `high`/`critical` 级别；豁免必须登记在 `scripts/audit-allowlist.json`，包含 `advisory`、`package`、`reason`、`reviewBy`（YYYY-MM-DD），过期或缺失字段视为失败，未使用条目提示清理；策略见 `docs/reference/audit-policy.md`。
- SAST：公开仓库或启用 GHAS 时使用 CodeQL（`security-extended`）；否则以 Semgrep OSS 或等价开源规则集替代，并保证本地可复现。
- 密钥扫描：`gitleaks/gitleaks-action` 对提交范围扫描，配合 GitHub Secret Scanning / Push Protection 仓库设置。
- SBOM：发布矩阵在安装依赖与打包前扫描源码树与 `pnpm-lock.yaml`（不扫描 `node_modules`/安装包产物），由 `anchore/sbom-action` 生成 CycloneDX JSON 根文件 `sbom-*.cdx.json`，随安装包制品上传，与现有 `supply-lock.json`/哈希审计并存而非替代。
- 自动依赖更新：Dependabot 为默认且唯一启用的配置（`.github/dependabot.yml`）；如管理员安装 Renovate App 并决定切换，必须先移除 Dependabot 配置，二者不得同时启用。

## 后果

- 正向：打包漂移在发布前失败；供应链可追溯，许可证与漏洞问题在 PR/定时任务中可见。
- 成本：新增原生依赖需同步打包配置、审计清单、许可证策略与平台矩阵；安全 workflow 可能因上游 advisory 噪声失败，需人工复核豁免与基线。
- 不变量：生产产物必须存在 `dist/main.js`、`preload.cjs`、runtime 锁与供应链清单；不得泄漏 retired 服务；未经复核不得使用新的 copyleft 依赖或未固定 SHA 的 Action。

## 验证

`pnpm package:installer`、`pnpm check:audit`、`pnpm check:licenses`、`apps/desktop/scripts/build-preload.ts`、`apps/desktop/scripts/audit-package.ts`、`.github/workflows/delivery.yml`、`.github/workflows/security.yml`、`scripts/audit-allowlist.json`、`docs/reference/audit-policy.md`、`docs/reference/license-policy.md`、`docs/adr/0021-three-platform-ci-test-matrix.md`。
