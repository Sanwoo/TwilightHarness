/**
 * Module: kernel/policy/native
 * Responsibility: confirmations for native app consent and OS permissions.
 * Boundary: pure functions; selections are validated by main before use.
 */
import type { NativeSelection } from '@workspace/shared/capabilities'
import { escapedText, type TrustedConfirmationRequest } from './shared.ts'

/** Confirmation for granting persistent consent to a native application. */
export const nativeConsentConfirmation = (selection: Pick<NativeSelection, 'identity' | 'bundleId' | 'pid'>): TrustedConfirmationRequest => ({
  kind: 'native-consent',
  title: '允许应用持久访问',
  message: `始终允许 Twilight Harness 访问「${escapedText(selection.identity.name)}」吗？`,
  detail: [
    `应用：${escapedText(selection.identity.name)}`,
    `Bundle ID：${escapedText(selection.bundleId ?? '（无）')}`,
    `可执行路径：${escapedText(selection.identity.executablePath ?? '（无）')}`,
    `PID：${selection.pid ?? '（未运行）'}`,
    `身份指纹：${escapedText(selection.identity.id)}`,
    '',
    '允许后，本机此 Profile 可以启动、观察、截图和控制该应用。此身份不认证发布者；系统辅助功能与屏幕录制权限需另行授予。',
  ].join('\n'),
  confirmLabel: '始终允许',
  cancelLabel: '拒绝',
})

/** Confirmation for requesting or opening settings for an OS permission. */
export const nativeOsPermissionConfirmation = (permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings'): TrustedConfirmationRequest => ({
  kind: 'native-os-permission',
  title: '请求系统原生权限',
  message: action === 'request' ? '允许向 macOS 请求系统权限吗？' : '允许打开 macOS 隐私与安全性设置吗？',
  detail: `权限：${permission === 'accessibility' ? '辅助功能' : '屏幕录制'}\n操作：${action === 'request' ? '触发系统原生权限请求' : '打开系统设置页面'}\n\n系统权限允许后可在本机读取窗口或屏幕内容；请确认这是你的真实操作。`,
  confirmLabel: action === 'request' ? '确认请求系统权限' : '确认打开设置',
  cancelLabel: '取消',
})
