import { app, Menu, nativeImage, Tray } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { desktopBrowserMenu, onBrowserMenuChange } from '../capabilities/browser/browser-desktop.ts'
import type { DesktopRuntimeState } from './lifecycle/desktop-state.ts'
import { restoreWindow } from './main-window.ts'
import { maintenanceMenu } from './maintenance-menu.ts'
import { diagnosticsMenu } from './diagnostics-menu.ts'

export interface RecoveryOptions {
  here: string
  iconPlatform: string
  appIcon: string
}

/** Install a platform tray and keep the Dock available as the macOS fallback. */
export const installRecovery = (state: DesktopRuntimeState, options: RecoveryOptions): void => {
  const menu = Menu.buildFromTemplate([{ label: '打开 Twilight Harness', click: (): void => restoreWindow(state) }, { type: 'separator' }, { label: '退出', click: (): void => app.quit() }])
  try {
    const trayName = process.platform === 'darwin' ? 'tray-macosTemplate' : `tray-${options.iconPlatform}`
    const icon = nativeImage.createFromPath(join(options.here, 'public', `${trayName}.png`))
    icon.addRepresentation({ scaleFactor: 2, buffer: readFileSync(join(options.here, 'public', `${trayName}@2x.png`)) })
    if (process.platform === 'darwin') icon.setTemplateImage(true)
    state.tray = new Tray(icon)
    state.tray.setToolTip('Twilight Harness')
    state.tray.setContextMenu(menu)
    state.tray.on('click', (): void => restoreWindow(state))
  } catch (error: unknown) {
    console.error('Tray unavailable:', error)
  }
  if (process.platform === 'darwin') {
    app.dock?.setIcon(options.appIcon)
    void app.dock?.show()
    app.dock?.setMenu(menu)
  }
  const updateBrowserMenu = (): void => {
    const browserItems = desktopBrowserMenu()
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Twilight Harness',
          submenu: [
            { label: '显示窗口', click: (): void => restoreWindow(state) },
            ...maintenanceMenu(() => state.local),
            ...diagnosticsMenu(state.diagnostics),
            { label: '浏览器', submenu: browserItems, enabled: browserItems.length > 0 },
            { label: '退出', accelerator: 'CommandOrControl+Q', click: (): void => app.quit() },
          ],
        },
        { role: 'editMenu' },
      ]),
    )
  }
  onBrowserMenuChange(updateBrowserMenu)
  updateBrowserMenu()
}
