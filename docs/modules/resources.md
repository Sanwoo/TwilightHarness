# 模块：resources

**责任范围**：工作区文件读写/搜索/变更追踪、附件与图片规范化、预览文档与沙箱预览窗口、present 文件登记、资源 IPC 与投影。
**不拥有**：项目授权与 Blob 存储（storage/app）、任务执行（execution）。

## 关键文件

- `workspace/workspace-tools.ts`、`workspace-fs.ts`、`workspace-search.ts`、`workspace-changes.ts`：受控路径解析、读写、搜索、轮次 Diff（临时）。
- `attachments/`：图片规范化、来源记录、请求缓存与执行路径。
- `preview/`：预览文档、HTML/CSP 安全包装、Office/表格预览 worker。
- `present-tool.ts`、`presented-files.ts`、`resource-service.ts`：present 登记与资源读取/打开授权。
- `resource-ipc.ts` / `runtime-resources-preload.ts`：适配器；内置运行环境状态仅经该桥供全局启动自检/按需修复横幅使用，不放进常驻设置页（见 [ADR-0044](../adr/0044-runtime-resources-startup-self-check.md)）。

## 端口

使用 `WorkspaceResources`、`ConversationResources`、`TaskApi`、`ProfileScopeResources`、`PluginRuntime` 等 facet；不引用组合对象。

## 不变量

- 所有路径解析必须通过授权 grant 与 containment；符号链接替换/路径逃逸拒绝。
- HTML/PDF 预览在无 preload 沙箱窗口，CSP 严格；资源事实按 scope 清理。
- `present` 只登记已有可访问文件，预览/打开读取源文件当前内容；不保证质量/完成度。
- 图片附件授权随项目 fileAccess 变化重验。

## 测试入口

`resources.test.ts`、`resource-reader.test.ts`、`resource-ipc.test.ts`、`preview-window-policy.test.ts`、Renderer `html-preview.test.tsx` / `spreadsheet-preview.test.tsx` / `resources.test.tsx`。

文档：[授权](../architecture/authorization.md)、[存储布局](../reference/storage-layout.md)。
