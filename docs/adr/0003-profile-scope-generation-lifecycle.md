# ADR-0003: Profile Scope / Generation 生命周期

- 状态：已接受
- 影响范围：`profile/`、`app/profile-controller.ts`、`app/lifecycle/`

## 背景

Profile 打开、挂起、恢复、退出重试与 Runtime 重建竞争同一批存储与任务资源；分散布尔值（`phase`、`connection`、`quitting`、`retiringRuntime`、`taskCloseStarted`）容易产生非法中间态与陈旧异步结果。

## 决策

- 每个 Profile scope 分配 `scopeId` 与 `generation`；所有读取和提交在边界核对，不匹配立即拒绝。
- Profile 生命周期由 `profile/profile-state-machine.ts` 的显式转移表驱动；正交字段（connection、quitting、retiringRuntime、taskCloseStarted）纳入同一状态对象。
- 应用生命周期由 `app/lifecycle/app-state-machine.ts` 驱动。
- 退出/释放由 `app/lifecycle/registry.ts` 按 order + dependencies 幂等执行；失败保留游标，可重试、可取消、可强制 finalize。
- 启动失败按逆序清理已创建资源；已释放存储不得重复关闭。
- 挂起/恢复与恢复重建保留现有存储与确认语义；未知外部效果不自动重放。

## 后果

- 正向：不存在未登记的 phase 赋值；非法转移直接抛错。
- 成本：新增状态事件时需同步转移表与测试。
- 不变量：`recover()` 必须核对磁盘后才解开冻结；`lost` Runtime 只能显式恢复。

## 验证

`profile-state-machine.test.ts`、`lifecycle-registry.test.ts`、`guarded-operation.test.ts`、`profile-storage.test.ts`。
