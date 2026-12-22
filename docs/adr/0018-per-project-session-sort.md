# ADR-0018: 按项目保存会话排序

- 状态：已接受
- 日期：2026-12-22
- 影响范围：`packages/shared` 会话 DTO、`apps/desktop` 会话目录与偏好、`apps/renderer` 侧栏项目排序

## 背景

侧栏把排序入口放到每个项目行上，用户期望在项目 A 选择“最近更新”或“手动排序”只影响项目 A。原有 `SessionCatalog` 和 `SessionDirectory` 只有单个全局 `sort`，`manageSession` 的 `sort` 不带项目，`move` 还会把全局排序改成 `manual`。继续复用该字段会导致在一个项目切换排序时所有项目一起变化，形成错误承诺。

## 决策

- `SessionCatalog` 新增可选字段 `projectSorts: Record<projectId, 'recent' | 'manual'>`；旧目录没有该字段时所有项目继承旧的全局 `sort`，不单独执行迁移写入，首次改动时再持久化。
- `SessionDirectory` 返回同一可选的 `projectSorts`。共享辅助函数 `sessionSortFor` 读取项目排序并在缺省时回退；`sortSessionsByProject` 按项目分组、分别排序后保持首次出现的项目顺序。目录投影只返回当前 Profile 仍存在的项目覆盖，写入排序或移动时也会清理已失效项目键。
- `manageSession` 的 `sort` 动作新增必填 `projectId`，只写该项目排序并校验项目可访问；`move` 完成手动调整后只把所属项目切换为 `manual`，保留全局 `sort` 作为旧项目默认值。
- 共享 DTO 增加可选映射和 `SessionSort` 类型；既有测试夹具无需立刻加入该字段，真实目录始终返回 `projectSorts` 映射。

## 替代方案

- **继续只有一个全局 `sort`**：实现最小，但一个项目的手动排序会改掉所有项目，和入口位置不一致，放弃。
- **只在 renderer 保存本地偏好**：无需改主进程，但不同 Profile/窗口无法一致恢复，刷新后也会与服务端顺序冲突，放弃。
- **要求旧目录启动时批量回写**：会额外触发存储写入和并发复杂度；可选字段 + 运行时回退已能兼容旧数据，暂不需要。

## 后果

- 正向：侧栏项目级排序语义真实，旧目录无需迁移即可工作。
- 成本与风险：会话 catalog 新增可选持久字段，仍受 `SessionCatalogSchema` 校验；`sort` 动作的调用方必须提供 `projectId`。
- 不变量：置顶会话仍排在项目内最前；默认 `recent` 按 `updatedAt` 降序；`manual` 按 `order` 升序并以 id 稳定排序；项目无覆盖时继续继承旧全局 `sort`。

## 验证

- `packages/shared/test/session-sort.test.ts`：单项目与按项目排序、旧默认回退。
- `apps/desktop/test/session-sort.test.ts`：旧 catalog 回退、项目 A 覆盖不影响 B、失效映射过滤与写入清理、手动移动只切所属项目、非法项目拒绝。
- `apps/renderer/test/browser/workspace-sidebar.test.tsx`：项目行排序入口提交带 `projectId` 的 `sort` 动作，切换项目 A 排序后项目 B 仍保持自己的模式。
- 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与相关质量门禁。
