/**
 * Module: app/diagnostics-menu
 * Responsibility: main-owned maintenance menu entries for viewing and exporting redacted diagnostics.
 * Boundary: native dialogs only; renderer never receives raw diagnostics or filesystem paths.
 */
import { dialog, type MenuItemConstructorOptions } from 'electron'
import { formatDiagnosticSummary, type Diagnostics } from './diagnostics.ts'

/** Build the native diagnostics summary/export commands; failures stay generic and local. */
export const diagnosticsMenu = (diagnostics: Diagnostics | undefined): MenuItemConstructorOptions[] => {
  if (!diagnostics) return []
  const view = (): void => {
    void dialog.showMessageBox({ type: 'info', title: '诊断摘要', message: 'Twilight Harness 本地诊断', detail: formatDiagnosticSummary(diagnostics.snapshot()) }).catch((): void => undefined)
  }
  const exportBundle = (): void => {
    void (async (): Promise<void> => {
      const selected = await dialog.showSaveDialog({ title: '导出诊断信息', defaultPath: `twilight-diagnostics-${Date.now()}.json` })
      if (selected.canceled || !selected.filePath) return
      diagnostics.exportBundle(selected.filePath)
      await dialog.showMessageBox({ type: 'info', title: '诊断信息已导出', message: '已导出脱敏诊断摘要与有界日志。', detail: '文件不包含凭据、会话正文或工具原始结果。' })
    })().catch((): void => {
      dialog.showErrorBox('诊断导出未完成', '未能写入所选位置；请检查目录权限后重试。')
    })
  }
  return [{ type: 'separator' }, { label: '查看诊断摘要…', click: view }, { label: '导出诊断信息…', click: exportBundle }]
}
