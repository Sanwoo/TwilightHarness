import { useEffect } from 'react'
import { flushAllStructuredDrafts } from '../workbench/conversation/editor/structured-drafts.ts'
import { flushPendingSessionDeletes } from '../workbench/sessions/pending-session-deletes.ts'
import { pendingChatAttachment } from '../workbench/conversation/editor/chat-attachment-state.ts'
import { currentSpeechCapture, useSpeechView } from '../workbench/conversation/speech/speech-state.ts'
import { useLocalView } from './local-state.ts'
import { useQuitState } from './quit-state.ts'
import type { QuitPreparationResult } from '@workspace/shared/shell'
import { getDesktopBridge } from './clients/app.ts'

/** Keep the fixed exit handshake alive across route changes, before main releases draft storage. */
export const useQuitPreparation = (): boolean => {
  const preparing = useQuitState((state) => state.preparing)
  useEffect((): (() => void) | undefined => {
    const bridge = getDesktopBridge()
    if (!bridge) return
    const body = document.body
    const previous = body.inert
    const unlock = useQuitState.subscribe(({ preparing }) => {
      body.inert = previous || preparing
    })
    let current: string | null = null
    const off = bridge.onQuitPreparation((request): void => {
      if (request.phase === 'cancel') {
        if (current === request.requestId) {
          current = null
          useQuitState.setState({ preparing: false })
        }
        return
      }
      current = request.requestId
      useQuitState.setState({ preparing: true, input: undefined })
      void (async (): Promise<void> => {
        let result: QuitPreparationResult
        try {
          const scope = useLocalView.getState().snapshot ?? undefined
          const speech = useSpeechView.getState()
          const capture = currentSpeechCapture()
          const recording = speech.phase !== 'idle' && (!capture || (scope?.scopeId === capture.scope.scopeId && scope.generation === capture.scope.generation))
          const input =
            pendingChatAttachment(scope) ??
            speech.pending.find((item) => item.scope.scopeId === scope?.scopeId && item.scope.generation === scope.generation)?.scope ??
            (recording ? capture?.scope : undefined)
          if (input || recording) {
            result = { requestId: request.requestId, status: 'blocked', message: '请回到工作台输入框，完成附件导入或处理待插入的语音转写，再退出。' }
            useQuitState.setState({ preparing: false, input })
          } else {
            if (scope) await flushAllStructuredDrafts(scope)
            await flushPendingSessionDeletes()
            result = { requestId: request.requestId, status: 'ready', message: '' }
          }
        } catch {
          result = { requestId: request.requestId, status: 'failed', message: '草稿保存未确认，内容仍保留在应用中。' }
        }
        if (current === request.requestId) await bridge.completeQuitPreparation(result)
      })().catch((): void => {
        // Main owns timeout/retry if the acknowledgement channel is no longer available.
      })
    })
    return (): void => {
      current = null
      off()
      unlock()
      body.inert = previous
      useQuitState.setState({ preparing: false })
    }
  }, [])
  return preparing
}
