# ADR-0015: 以本地文件夹作为项目入口

- 状态：已接受
- 日期：2026-12-21
- 影响范围：`packages/shared/src/shell/local.ts`、`apps/desktop/src/storage/project-state.ts`、`apps/desktop/src/storage/local-files.ts`、`apps/desktop/src/kernel/policy/files.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/desktop/src/app/privileged-actions/execution.ts`、Renderer 工作台/侧边栏/项目设置对话框、测试与文档

## 背景

旧流程让用户先输入项目名称创建空项目，再到“本机设置 → 本地资源与设置”单独选择授权目录。项目本身没有文件夹，工作目录只能回退到第一条目录授权；对以代码/文件为中心的桌面工作台来说，用户期望打开项目时直接选择本地文件夹，项目名称由文件夹派生，后续文件与会话自然归属该项目。

## 决策

- **文件夹即项目入口。** 移除产品界面的“仅输入名称创建空项目”入口和对应桥方法；首页空状态与侧边栏（工作区 `+`、头部更多菜单与空项目按钮）都调用同一个 `openProjectFolder` 流程；设置页已不再承载项目创建/关联入口，项目权限与管理由侧边栏项目设置 Dialog 承载。取消文件夹选择器或原生确认窗口时返回 `cancelled` 结果，不改变快照、不显示错误条。
- **路径只由主进程产生。** `openProjectFolder` 的输入只有 scope、generation、expectedRevision；主进程通过 `dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory', 'promptToCreate', 'dontAddToRecent'] })` 选择目录，经 `resolveDirectoryGrant` 规范化并校验非根目录、非用户主目录、非符号链接与 `device / inode` 身份。Renderer 仍不能传入路径。
- **原生确认后才能提交。** 新建项目使用独立的 `projectFolderGrantConfirmation` 原生确认，展示派生名称、完整规范路径与文件访问效果。确认前和确认后都检查 revision 与目标身份；确认期间状态漂移时拒绝且不留下半写入项目。
- **一次原子提交创建项目与根授权。** 成功时在同一 `ProjectsState` 提交中创建项目、第一条普通目录授权、`fileAccess: true`，并保持 `modelSend` 与 `browserAccess` 为 `false`。项目名使用规范文件夹的 `basename`，先校验 `LocalName` 限制（非空、≤160 字符、无控制字符/路径分隔符）。首条有效普通目录授权继续作为工作目录来源，不新增持久化字段。
- **同一文件夹复用已有项目。** 通过快照中只读展示的项目文件夹规范路径匹配已有项目：匹配时返回 `existing` 与已有项目 ID，不创建重复项目或重复授权，也不因重复打开而静默重新开启已关闭的 `fileAccess`；若文件访问关闭，返回提示由用户在设置中重新启用。
- **路径只做只读展示。** `LocalProject.folder` 暴露 `{ grantId, name, path }`（无有效普通授权时为 `null`），用于侧边栏提示、项目设置对话框展示与重复项目匹配；该路径从不作为请求输入或授权依据。
- **保留额外目录授权。** 项目根文件夹之外的“添加授权目录”继续使用现有 `chooseDirectory` 流程；新项目创建后项目文件夹为第一条授权，额外授权只追加，不替换项目根。
- **不做旧数据迁移。** 开发阶段不保留仅名称项目的关联流程；无文件夹的旧测试数据可直接清理，旧记录仍能按快照 `folder: null` 读取而不崩溃。

## 替代方案

- 保留名称创建后跳转设置页选目录：两步入口分散，仍会创建没有工作目录的项目，拒绝。
- Renderer 选择或提交路径、主进程直接信任：突破现有路径授权边界，拒绝。
- 同一文件夹创建多个项目：产生同名重复项目和重复授权，拒绝。
- 为项目新增持久化根路径字段：与首条普通目录授权语义重复且需要格式迁移，在本阶段不采用；现有目录授权已保存根路径与身份。

## 后果

- 正向：首次打开、侧边栏新增一致，项目天然绑定本地文件夹；权限仍经主进程原生确认并可审计。
- 成本：`LocalProject` 快照增加只读 `folder` 字段，相关 fixture/浏览器测试同步更新；Electron 工作台测试需要 mock 系统文件夹选择器与确认窗口；目录确认文案增加“创建项目并授权文件夹”语义。
- 不变量与锚点：`openProjectFolder` 不接收路径；`project-folder.test.ts`、`local-files.test.ts` 覆盖取消、原子创建、重复复用与确认期间漂移；`interaction-ownership.test.tsx`、`workbench-electron.ts` 覆盖界面入口与工作台流程。

## 验证

`pnpm --filter @workspace/desktop test`（`project-folder.test.ts`、`local-files.test.ts`、`profile-storage.test.ts`）、`pnpm --filter @workspace/renderer test`、`pnpm test:workbench`、`pnpm lint`、`pnpm typecheck`、`pnpm build` 及相关质量门禁。
