import { createSessionDraft } from '../../app/session-draft.ts'

export const taskLabels = { pending: '待认领', in_progress: '进行中', completed: '已完成', deleted: '已删除' }
export const memberLabels = { provisioning: '创建中', active: '已创建', failed: '创建失败', running: '执行中', inactive: '空闲' }
export const parseWriteScopes = (scopes: string): string[] =>
  scopes
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean)
export const taskDrafts = createSessionDraft<{ revision: number; subject: string; description: string; scopes: string }>()
export const dependencyDrafts = createSessionDraft<{ revision: number; dependencies: string }>()
export const ownerDrafts = createSessionDraft<{ revision: number; owner: string }>()
