import type { ChatScope } from '@workspace/shared/sessions'
import { create } from 'zustand'

export const useQuitState = create<{ preparing: boolean; input?: ChatScope | undefined }>(() => ({ preparing: false }))
