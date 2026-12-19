# 状态机索引

| 状态机                | 实现                                                                    | 事件表/转移                                                             | 测试                                                                   |
| --------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Application           | `app/lifecycle/app-state-machine.ts`                                    | `starting → ready → quitting → draining → exited / failed`              | `lifecycle-registry.test.ts`、`app-state-machine.test.ts`              |
| Profile               | `profile/profile-state-machine.ts`                                      | `closed/open...` + connection/quitting/retiringRuntime/taskCloseStarted | `profile-state-machine.test.ts`                                        |
| Quit 顺序             | `app/lifecycle/registry.ts`                                             | order + dependencies 拓扑；幂等重试与 finalizer                         | `lifecycle-registry.test.ts`                                           |
| Task 持久阶段         | `packages/shared/tasks` + `execution/control/task-state-transitions.ts` | version + attempt 守卫的纯转移函数                                      | `packages/shared/test/task-domain.test.ts`、`execution-guards.test.ts` |
| Usage/模型重试        | `execution/models/pi-request-retry.ts`、`pi-provider-failure.ts`        | 退避、失败分类、取消                                                    | `pi-agent-runtime.test.ts`                                             |
| Conversation 历史读取 | Renderer `conversation-history-controller.ts`                           | 首页/尾页/锚点/合并/陈旧响应拒绝                                        | `conversation-history-controller.test.ts`                              |

## 图示

- 应用与 Profile：[profile-lifecycle.md](../architecture/profile-lifecycle.md)
- 任务与工具：[task-execution.md](../architecture/task-execution.md)
- 历史游标：[history-pagination.md](../architecture/history-pagination.md)
- 授权队列：[authorization.md](../architecture/authorization.md)
