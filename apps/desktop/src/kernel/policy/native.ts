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
  message: action === 'request' ? '允许向 macOS 请求系统权限吗？' : '允许打开 macOS 隐私与安全性设置吗？',
  detail: `权限：${permission === 'accessibility' ? '辅助功能' : '屏幕录制'}\n操作：${action === 'request' ? '触发系统原生权限请求' : '打开系统设置页面'}\n\n系统权限允许后可在本机读取窗口或屏幕内容；请确认这是你的真实操作。`,
  confirmLabel: action === 'request' ? '确认请求系统权限' : '确认打开设置',
  cancelLabel: '取消',
})
