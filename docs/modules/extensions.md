# 模块：extensions

**责任范围**：插件（Plugin）生命周期与包校验、插件宿主、插件工具与设置；技能（Skills）路径、设置与受信任技能清单/摘要。
**不拥有**：工具注册表实现（execution/tools）、Profile 生命周期（app/profile）。

## 关键文件

- `plugins/plugin-manager.ts`：检查/安装/更新/禁用/卸载、包状态与操作记录。
- `plugins/plugin-host.ts`、`plugin-package.ts`、`plugin-tools.ts`、`plugin-ipc.ts`。
- `skills/skill-paths.ts`、`skill-settings.ts`、`filesystem-skills.ts`、`trusted-skills.ts`、`trusted-skill-manifest.ts`。

## 不变量

- 插件安装/更新/启用、外部代码、构建操作与内置插件设置修改需原生确认（`plugin-management` / `plugin-builds` / `plugin-settings`）。
- 插件包校验与内容边界由 main 执行；Renderer 插件客户端不得进入主工作台文档。
- 受信任技能按字节计算 SHA-256（LF 固定；`trusted-skill-manifest.ts` 是清单来源）；打包产物由审计验证。
- 新增技能根目录/修改技能设置属于受保护变更。

## 端口

消费 `CapabilityResources`、`ExecutionResources`、`ProfileScopeResources`、`PluginRuntime`。

## 测试入口

`plugin-manager.test.ts`、`capability-authorization.test.ts`、Renderer `plugin-client-state.test.tsx` / `plugin-settings.test.tsx`。

文档：[打包供应链 ADR](../adr/0010-packaging-runtime-supply-chain.md)、[权限矩阵](../reference/permission-matrix.md)。
