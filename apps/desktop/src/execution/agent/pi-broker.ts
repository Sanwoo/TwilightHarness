/** Public facade for the Pi Runtime execution boundary bound to one main or child actor. */
import type { PiBroker, PiBrokerOptions } from './pi-broker-contract.ts'
import { createBrokerContext, recordBrokerEvent } from './pi-broker-core.ts'
import { closeBroker, handleBroker } from './pi-broker-operations.ts'
import { prepareBroker } from './pi-broker-prepare.ts'
import { createBrokerModelRequests, createBrokerToolBatch } from './pi-broker-wiring.ts'

/** Evaluation-only policy injection and public broker operations exposed to the Runtime host. */
export type { PiEvaluationPolicy, PiBroker } from './pi-broker-contract.ts'

/**
 * Pi Runtime 与 main 之间的执行边界，每个主代理或子代理绑定一个 Broker。
 * Runtime 提出模型请求、工具意图和结果；Broker 核验当前任务与权限，并通过 main 的存储提交事实后回复。
 * 修改执行策略、能力准入或恢复行为应从这里及其下属模块入手，不能只修改 Runtime 的提示词或工具声明。
 */
export const createPiBroker = (options: PiBrokerOptions): PiBroker => {
  const ctx = createBrokerContext(options)
  ctx.requests = createBrokerModelRequests(ctx)
  ctx.tools = createBrokerToolBatch(ctx)
  return {
    appendEvent: (event) => recordBrokerEvent(ctx, event),
    prepare: () => prepareBroker(ctx),
    close: (force = false) => closeBroker(ctx, force),
    handle: (operation) => handleBroker(ctx, operation),
  }
}
