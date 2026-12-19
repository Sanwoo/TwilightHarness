# 故障排查

| 现象                                                  | 可能原因                                                 | 处理                                                                                                                   |
| ----------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 启动提示本地数据格式不兼容，原文件已保留              | Profile 缺 marker、未知格式或旧 `conversation-v1` 未迁移 | 按提示路径保留原目录；使用兼容版本读取或从已验证备份恢复；不要手改 `store-format`                                      |
| “本地保存未确认，请核对磁盘后恢复”                    | 写入失败触发存储冻结（`onWriteFailure`）                 | 检查磁盘空间/权限/损坏文件；通过应用内恢复流程 `recoverLocalStorage`，不要直接删除 `projects.json`                     |
| 退出时提示草稿或检查点保存失败                        | 退出排空/准备失败，Lifecycle step 未完成                 | 选择“重试保存并退出”；取消只回到 ready；强制退出仅保留最近确认快照                                                     |
| Profile lifecycle requires recovery or shutdown retry | Profile 处于 suspended/recovering/closed 的非 ready 状态 | 先完成 OS resume、显式 `recover()`；`lost` Runtime 必须恢复而非自动重试                                                |
| Unauthorized local resource request                   | IPC sender/URL/参数个数不匹配                            | 确认通过主窗口可信文档调用；不要绕过 registration 直接 invoke                                                          |
| 打开外部链接/原生权限/模型发送没有反应                | 确认被取消或请求漂移                                     | 查看确认文案与操作记录；刷新后重新发起（binding 变化会拒绝提交）                                                       |
| 插件/MCP/Web 设置保存失败                             | revision 冲突或语义变化需重新确认                        | 重新读取当前设置后再提交，不重放旧确认                                                                                 |
| Renderer 浏览器测试超时                               | 未安装 Chromium / 隐藏窗口定时器 / act flush 缺失        | `pnpm --filter @workspace/renderer exec playwright install chromium`；使用显式 fake clock 与 `act`/`settleBrowserTest` |
| 打包审计 Missing production resource                  | 新入口/资源未纳入清单，或 retired 入口残留               | 对照 `apps/desktop/scripts/audit-package.ts` 与 `execution-manifest.ts` 更新源清单，不绕过审计                         |
| Windows 沙箱/终端测试失败                             | 平台条件或 LF 换行漂移                                   | 在 `windows-2022` 运行 `test/windows-sandbox.test.ts`；检查 `.gitattributes` 与适配器分支                              |

更多背景：[生命周期](../architecture/profile-lifecycle.md)、[存储恢复](../architecture/storage-recovery.md)、[权限矩阵](../reference/permission-matrix.md)。
