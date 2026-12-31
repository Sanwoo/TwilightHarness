# ADR-0038: 本地语音模型标识、跨 Profile 缓存与离线目录提示

- 状态：已接受
- 日期：2026-12-31
- 影响范围：`apps/desktop` 的语音服务、主服务装配与缓存路径，`apps/renderer` 的本地语音设置，相关文档与测试

## 背景

本地语音使用固定的 SenseVoice + Silero VAD 资源，原先把模型缓存放在当前 Profile 目录 `speech-models/sensevoice-int8` 下。用户切换 Profile 或新建 Profile 后需要重复下载约 230 MiB 模型；设置页只显示缓存位置和下载大小，未说明模型身份，也未在离线模式提示目录中至少需要哪些文件。模型资源是应用级可重建缓存，不含用户私密配置，应与 Profile 隔离并跨 Profile 复用。

## 决策

- **模型身份与固定资源。** 本地语音模型为 SenseVoice Small int8（支持中/英/日/韩/粤）+ Silero VAD；固定文件为 `model.int8.onnx`、`tokens.txt`、`silero_vad.onnx`，下载与离线校验都要求普通文件（非符号链接）、大小与 SHA-256 精确匹配，缺失或不符时离线模式不下载并报错。
- **模型缓存跨 Profile 共享。** 在线下载与默认缓存统一使用 `<userData>/speech-models/sensevoice-int8/`，所有 Profile 共享同一份文件；`SpeechServiceOptions` 分离 Profile 内的设置目录 `directory` 与机器级 `userData`，主服务从 Electron `app.getPath('userData')` 注入后者。Profile 内的 `speech.json` 继续保存来源、语言与离线目录等配置，不跨 Profile 共享。
- **旧缓存不自动迁移。** 升级后旧 `<profile>/speech-models/sensevoice-int8` 文件保留不动，不会删除用户数据；新共享路径校验通过后直接复用，否则按既有流程重新下载或由用户选择离线目录。
- **设置页明确模型与离线要求。** 模型文件区直接展示模型名称；仅当选择离线来源时，在“离线资源目录”旁展示 lucide `CircleHelpIcon` 问号按钮，通过 shadcn Tooltip（`TooltipHint`）说明目录需直接包含的三个固定文件与普通文件/版本要求。触发按钮使用可聚焦的 `<button>` 与 `aria-label`，图标 `aria-hidden`，保留键盘与读屏可访问性。

## 替代方案

- 继续按 Profile 缓存：切换 Profile 会重复下载，且同一台电脑浪费磁盘。
- 把模型缓存放进用户选择的离线目录默认路径：用户下载来源和目录授权不同，无法保证所有 Profile 一致可用，也会引入跨 Profile 目录授权问题。
- 直接迁移旧 Profile 缓存：多 Profile 可能存在多份或不完整文件，移动/覆盖会改变用户目录并引入校验与并发复杂度；保留旧文件并重新下载更简单安全。

## 后果

- 正向：同一台电脑只需下载一次模型，所有 Profile 复用；用户能明确知道下载的模型和离线目录最低要求。
- 成本与风险：旧 Profile 内已有缓存不会自动复用，首次升级后可能需要重新下载约 230 MiB；共享目录写入仍遵循原子发布、SHA-256 校验与符号链接拒绝，错误会回显在设置页状态中。
- 不变量：`speech.json` 配置仍为 Profile 私有且不进入备份；模型缓存不属于 Profile 备份范围；离线目录校验失败不会联网回退下载。
- 代码锚点：`apps/desktop/src/capabilities/speech/speech-service-operations.ts`、`speech-service.ts`、`apps/desktop/src/app/main-services.ts`、`apps/desktop/src/bootstrap.ts`、`apps/renderer/src/settings/speech-settings.tsx`、`speech-settings-parts.tsx`、`settings-pages.test.tsx`、`speech-service.test.ts`。

## 验证

- `apps/desktop/test/speech-service.test.ts` 覆盖两个 Profile 共享同一 `cacheDirectory` 且配置目录各自独立。
- `apps/renderer/test/browser/settings-pages.test.tsx` 覆盖模型名称展示、离线目录问号按钮与 Tooltip 三个必需文件名。
- `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`。
