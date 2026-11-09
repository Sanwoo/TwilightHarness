import Store from 'electron-store'
import { ipcMain } from 'electron'
import { createShellStorage, type ShellStorage } from './shell-checkpoints.ts'
import type { StoredSnapshot } from '@workspace/contracts'

/** Open the main-only shell probe store. */
export const openShellStorage = async (userData: string): Promise<ShellStorage> => {
  const disk = new Store<{ snapshot: StoredSnapshot }>({ name: 'shell-state', cwd: userData, clearInvalidConfig: false })
  // electron-store installs a legacy renderer helper automatically; our preload never uses it.
  ipcMain.removeAllListeners('electron-store-get-data')
  return createShellStorage({
    /** Read the sole persisted snapshot; no key comes from another process. */
    read: (): unknown => disk.get('snapshot'),
    /** Write atomically through electron-store before acknowledging the caller. */
    write: (snapshot: StoredSnapshot): void => {
      disk.set('snapshot', snapshot)
    },
  })
}
