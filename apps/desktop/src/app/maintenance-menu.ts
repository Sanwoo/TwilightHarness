import { app, dialog, session, type MenuItemConstructorOptions } from 'electron'
import type { ProfileController } from './profile-controller.ts'
import { clearRebuildableCache, restoreBackup, writeBackup, UnsupportedBackupError } from '../storage/local-backup.ts'

/** Native-only maintenance keeps file paths and consistent-copy authority out of Renderer and Runtime. */
export const maintenanceMenu = (controller: () => ProfileController | undefined): MenuItemConstructorOptions[] => {
  /** Serialize one selected maintenance operation and report only a safe completion or failure message. */
  const run = (kind: 'backup' | 'restore' | 'cache'): void => {
    void (async (): Promise<void> => {
      const local = controller()
      if (!local) throw new Error('Application unavailable')
      let source: string | undefined
      if (kind === 'restore') {
        const selected = await dialog.showOpenDialog({ title: '选择备份目录（恢复到隔离目录，不启动任务）', properties: ['openDirectory'] })
        if (selected.canceled) return
        source = selected.filePaths[0]
      }
      let parent: string | undefined
      if (kind !== 'cache') {
        const selected = await dialog.showOpenDialog({ title: '选择保存父目录', properties: ['openDirectory', 'createDirectory'] })
        if (selected.canceled) return
        parent = selected.filePaths[0]
      }
      const result = await local.maintain(async (directory, identity, historyRoot): Promise<string> => {
        if (kind === 'backup') return writeBackup(directory, parent!, identity, app.getVersion(), undefined, historyRoot)
        if (kind === 'restore') return restoreBackup(source!, parent!, identity, app.getVersion())
        clearRebuildableCache(directory, historyRoot)
        await session.defaultSession.clearCache()
        return '已清除可重建索引、派生图片、暂存区和页面缓存；草稿、输入、收发队列及检查点保留。'
      })
      await dialog.showMessageBox({
        type: 'info',
        message: kind === 'restore' ? '备份已核验并恢复到隔离目录。未激活任务；须核对本机 Profile、核对原执行设备和未知副作用。' : '维护完成；任务保持暂停。',
        detail: result,
      })
    })().catch((error: unknown): void =>
      dialog.showErrorBox('维护未完成', error instanceof UnsupportedBackupError ? error.message : '未能停止写入或核验版本、文件及 Profile。原数据保持保留；请检查本机保存状态。'),
    )
  }
  return [
    { label: '备份当前 Profile（暂停任务）', click: (): void => run('backup') },
    { label: '核验并隔离恢复备份', click: (): void => run('restore') },
    { label: '仅清理可重建缓存', click: (): void => run('cache') },
  ]
}
