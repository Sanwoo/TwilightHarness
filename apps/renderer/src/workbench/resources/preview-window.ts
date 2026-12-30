import type { ResourceScope } from '@workspace/shared/resources'
import { useRef, useState } from 'react'
import { desktopClient } from '../../app/clients/resources.ts'
import { settleAsync } from '../../app/async-result.ts'

export const previewWindowOpenedMessage = '已在主进程管理的独立无桥沙箱预览窗口打开。'

export const usePreviewWindowOpen = (url: string, failureMessage: string): { busy: boolean; message: string; open: () => Promise<void> } => {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const lock = useRef(false)
  const open = async (): Promise<void> => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    const outcome = await settleAsync(() => desktopClient.openPreviewWindow({ url }))
    setMessage(outcome.ok ? previewWindowOpenedMessage : failureMessage)
    lock.current = false
    setBusy(false)
  }
  return { busy, message, open }
}

export interface ActiveHtmlPreview {
  scope: ResourceScope
  requestId: string
  resourceKey: string
  version: string
  interactive: boolean
  url?: string
}

export const cancelHtmlPreview = (entry: ActiveHtmlPreview): void => {
  void desktopClient.cancelResourceRead({ ...entry.scope, requestId: entry.requestId }).catch((): void => {})
}
