# 许可证策略

依赖许可证由 `pnpm check:licenses` 在本地与 CI 执行校验：读取 `pnpm licenses list --json`，按 `scripts/license-policy.json` 评估 SPDX 表达式（`OR` 分支任一可接受则通过对应分支，`AND` 需全部可接受）。

## 允许的许可证

宽松许可证可按常规使用：`0BSD`、`Apache-2.0`、`BlueOak-1.0.0`、`BSD-2-Clause`、`BSD-3-Clause`、`CC0-1.0`、`CC-BY-4.0`、`ISC`、`MIT`、`Python-2.0`、`Unlicense`、`WTFPL`。

弱 copyleft：`MPL-2.0` 允许用于 axe-core、lightningcss 等文件级 copyleft 组件；分发时保留许可证与源码获取方式，不修改其源码。

## 复核例外

`LGPL-3.0-or-later` 仅允许匹配 `^@img/sharp-libvips-` 的原生二进制包：随 sharp 安装包动态加载，不修改 LGPL 组件源码；发布时保留许可证与可替换说明。升级 sharp 或改变原生二进制安装方式时需复核该例外是否可移除。

## 处理新许可证

- 出现未列出的许可证或新的 copyleft 包时 `pnpm check:licenses` 失败并列出包名、版本与许可证。
- 评估是否替代依赖；确需保留时，先评审再在 `scripts/license-policy.json` 添加带 `packagePattern`、`reason`、`cleanup` 的最小范围例外，避免按整类许可证放行。策略脚本会校验字段非空与正则合法。
- 未知/缺失许可证一律视为不合规，不得静默忽略。
- 许可证变更记录在 PR 说明与必要的 ADR 更新中。
- OpenCode v2.6.6 websearch provider 实现按 MIT 许可证复制到 `apps/desktop/src/capabilities/web/opencode/` 并保留 `LICENSE`；不引入 Effect 作为依赖。
- 第三方底层库替换清单与供应链说明见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)：`agent-desktop`（Apache-2.0，发布前复核上游 LICENSE 文件）、`@deepseek-ai/dsh-sandbox-windows-acl`（BSD-3-Clause）、`@js-temporal/polyfill`（ISC）、`croner`（MIT）、`@earendil-works/pi-codemode`/`quickjs-wasi`（MIT）、`@tanstack/react-virtual`（MIT）；打包通知见 `apps/desktop/src/platform/resources/THIRD-PARTY-NOTICES.md`。

相关文档：[ADR-0010](../adr/0010-packaging-runtime-supply-chain.md)、[发布检查清单](../runbooks/release-checklist.md)。
