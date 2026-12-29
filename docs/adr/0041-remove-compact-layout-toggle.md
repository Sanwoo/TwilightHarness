# ADR-0041: 移除紧凑布局开关并固定紧凑间距

- 状态：已接受
- 日期：2026-12-29
- 影响范围：`packages/shared/src/shell/local.ts`、`apps/desktop/src/storage/{profile-storage-schema,ui-preferences,local-backup-collect}.ts`、`apps/desktop/src/app/profile-resources-stores.ts`、`apps/renderer/src/settings/settings-page-general.tsx`、`apps/renderer/src/workbench/{workbench-page,workbench-page-state}.tsx`、`apps/renderer/src/workbench/conversation/conversation.css`、测试与文档

## 背景

“通用偏好”此前提供“紧凑布局”开关，对应 `UiPreferences.density` 与 `data-density` 属性。实际实现只通过两条 `[data-density='compact']` CSS 规则缩小对话流上下内边距与轮次间距（顶部 40→24px、底部 24→16px、轮内 24→16px、轮后 32→24px），并不影响设置说明所称的“列表与侧栏间距”。开关收益很低、说明不准确，还增加持久化字段、IPC 表单字段、状态订阅与可切换样式分支。

## 决策

- **移除开关与可切换分支。** 删除通用偏好中的“紧凑布局”开关；从 `UiPreferencesSchema`、`Preferences`、`defaultPreferences`、`projectPreferences`、IPC `saveUiPreferences` 输入与派发字段中移除 `density`；Renderer 不再读取偏好密度，首页不输出 `data-density`，CSS 删除全部 `[data-density='compact']` 规则与属性选择器。
- **固定采用紧凑间距。** `.conversation-thread` 基础样式直接使用紧凑值：`padding: 24px 32px 16px`；`.conversation-turn` 使用 `gap: 16px; margin-bottom: 24px`。小屏媒体查询保持 `padding: 24px 16px 16px`。共享资源面板按窗口宽度禁用分栏的响应式逻辑（`useCompactWorkspace`）与此偏好无关，保持不变。
- **持久化兼容但不保留可写字段。** 旧 Profile 的 `ui-preferences.json` 仍可能含 `density`：`normalizePreferencesState` 在打开存储时仅丢弃该退役字段后执行精确 `PreferencesStateSchema` 校验，其他多余字段仍拒绝；`collectBackup` 校验包含偏好文件的备份时也使用同一归一化，保留原字节用于摘要与恢复。`DurableStore` 仍以归一化状态参与磁盘漂移比较与首次确认写入，首次成功保存后磁盘文件不再包含 `density`；不会在打开/恢复时自动改写磁盘。新 IPC DTO 严格拒绝 `density`。
- **只改本次偏好范围。** 项目永久删除、会话删除、阅读位置与资源布局偏好逻辑保持；不引入新的偏好抽象或迁移版本。

## 替代方案

- **保留开关并修正说明文案**：仍需维护 `density` 字段、DTO、状态订阅和两套样式，收益仅十几像素留白，放弃。
- **保留字段但忽略写入**：会继续传播无用字段并暴露可选状态，不如从当前 schema 明确移除；旧持久化通过领域校验归一化兼容。
- **打开时立即重写旧文件去掉字段**：会在加载阶段产生非用户触发的写入并可能触发写入冻结，采用首次确认写入自然收敛。

## 后果

- 正向影响：通用偏好更简洁；对话密度不再可切换，少一个字段、IPC 分支、状态读取和 CSS 条件规则。
- 成本与风险：旧 Profile 与旧备份含 `density` 时需依赖归一化校验；新代码向 `saveUiPreferences` 提交 `density` 会被 schema 拒绝；旧版本 Renderer 不兼容新 DTO（同版本随应用一起发布）。
- 必须保持的行为不变量与测试锚点：打开旧 `ui-preferences.json` 保留其他偏好、忽略 `density`，首次保存落盘无 `density`；备份校验接受旧偏好；新 DTO 与默认偏好不含 `density`；通用偏好页不渲染开关；对话流在桌面与小屏均直接使用紧凑间距且无 `data-density`。

## 验证

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`；相关测试 `packages/shared/test/settings-simplification.test.ts`、`apps/desktop/test/profile-storage.test.ts`、`apps/renderer/test/browser/layout.test.tsx`、`apps/renderer/test/browser/settings-pages.test.tsx`、`apps/renderer/test/browser/session-delete.test.tsx`。文档：[storage-layout](../reference/storage-layout.md)、[storage](../modules/storage.md)、[renderer](../modules/renderer.md)。
