import { Type, type Static, type TSchema } from 'typebox'
import { LocalId, Revision } from './identity.js'

const exact = { additionalProperties: false }
// scopeId + generation 标识一次打开的资源作用域；恢复后旧请求不能因 Profile 名称相同而继续有效。
export const ScopeInput = Type.Object({ scopeId: LocalId, generation: LocalId }, exact)
export const CommitInput = Type.Object({ ...ScopeInput.properties, expectedRevision: Revision }, exact)

/**
 * 一个 IPC 方法的共同契约：main 注册处理器，preload 构造桥方法并校验返回值。
 * 新增方法时在所属领域的 methods 中定义 channel 和 schema，由此派生桥接类型。
 */
export interface IpcMethod {
  readonly channel: string
  readonly input: TSchema
  readonly output: TSchema
  readonly noInput?: true
  readonly voidOutput?: true
}

export type IpcMethodsBridge<Methods extends Record<string, IpcMethod>> = IpcBridge<
  { [Name in keyof Methods]: Methods[Name]['input'] },
  { [Name in keyof Methods]: Methods[Name]['output'] },
  { [Name in keyof Methods]: Methods[Name] extends { readonly noInput: true } ? Name : never }[keyof Methods]
>

/** Named request/response operations only; event and native-value adapters remain explicit. */
export type IpcBridge<Inputs extends Record<string, TSchema>, Outputs extends { [M in keyof Inputs]: TSchema }, NoInput extends keyof Inputs = never> = {
  [M in keyof Inputs]: M extends NoInput ? () => Promise<Static<Outputs[M]>> : (input: Static<Inputs[M]>) => Promise<Static<Outputs[M]>>
}
