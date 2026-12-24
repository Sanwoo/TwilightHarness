# ADR-0013: Schedule 本地 Gregorian 求值与校验编译缓存

- 状态：已被 [ADR-0020](0020-third-party-harness-substitutes.md) 部分替代（日程底层改回 Temporal polyfill + croner 薄适配）
- 日期：2026-12-20
- 影响范围：`packages/shared/src/schedules/*`、`packages/shared/src/common/validation.ts`、`apps/desktop/src/sessions/conversation-history*.ts`

## 背景

Schedule 语义原先依赖 `@js-temporal/polyfill`，在 cron/DST 热点上开销高（基线 cron 200 次约 448ms、daily DST 500 次约 75ms）。同时 `parseDto` 每次调用 TypeBox `Value.Check`，大 DTO 重复解释较慢。替换实现必须保持既有的 PlainDateTime/Instant 解析、字段 coercion、范围与错误消息、时区 canonicalization/offset 行为和 DST 语义不回归。

## 决策

- 用 `schedule-zone.ts`、`schedule-instant.ts`、`schedule-fields.ts` 实现 proleptic Gregorian 算术、RFC 9557 解析与 Intl-backed 时区转换；移除 `@js-temporal/polyfill` 依赖。
- 仅支持 `iso8601`/`gregory` 日历；其他已识别日历 fail-closed 抛出 `Unsupported calendar`，避免静默按 Gregorian 解释非 ISO 年份。
- DTO 校验缓存 TypeBox `Compile` 实例，并重写 `additionalProperties: false` 为 `{not:{}}` 以对齐 `Value.Check` 的原型继承语义；缓存用 schema 签名/指纹检测原地修改，布尔 schema 与非序列化 schema 回退 `Value.Check`。
- 历史索引与日程时区增加有界缓存，并在条目原地重排/替换时失效或重建。

## 替代方案

- 保留 polyfill：满足行为一致性但性能不达标。
- 用完整日历换算替换非 ISO 日历：需要额外的大段日历数据，当前 schedule 输入只使用 ISO 本地日期时间，超出必要范围。

## 后果

- 正向：cron/DST 基准提升约 28–55x，大 DTO 校验约 5x（TaskState）至 50x（消息数组），无外部 Temporal 依赖。
- 成本：需要维护本地语义实现，差分测试 `packages/shared/test/schedule-temporal-parity.test.ts` 与 `schedule-form.test.ts` 锁定行为；新增日历类型需显式实现或拒绝。
- 不变量：无效输入、范围/时区错误消息、DST gap/overlap 解析与字段 coercion 错误保持旧语义；历史租约与日志格式不变。

## 验证

`packages/shared/test/schedule-temporal-parity.test.ts`、`packages/shared/test/schedule-form.test.ts`、`packages/shared/test/schedule-occurrences.test.ts`、`packages/shared/test/common-json-validation.test.ts`、`apps/desktop/test/conversation-history.test.ts`、`apps/desktop/test/session-journal.test.ts`、`pnpm test:perf:shared`、`pnpm check:maintainability`、`pnpm check:architecture`。
