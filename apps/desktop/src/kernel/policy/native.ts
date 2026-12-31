/**
 * Module: kernel/policy/native
 * Responsibility: confirmations for native OS permissions.
 * Boundary: pure functions; permission requests are validated by main before use.
 */
import type { TrustedConfirmationRequest } from './shared.ts'

/** Confirmation for requesting or opening settings for an OS permission. */
export const nativeOsPermissionConfirmation = (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings'): TrustedConfirmationRequest => ({
  kind: 'native-os-permission',
  title: '请求系统原生权限',
  message: action === 'request' ? '请求 macOS 系统权限？' : '打开 macOS 隐私与安全性设置？',
  detail: `权限：${permission === 'accessibility' ? '辅助功能' : '屏幕录制'}\n允许后可在本机读取窗口或屏幕内容。`,
  confirmLabel: action === 'request' ? '确认请求系统权限' : '确认打开设置',
  cancelLabel: '取消',
})
