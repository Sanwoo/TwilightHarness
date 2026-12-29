import { app, Menu, nativeImage, Tray, type MenuItem, type MenuItemConstructorOptions } from 'electron'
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
  let loginAtStartup: boolean
  try {
    loginAtStartup = app.getLoginItemSettings().openAtLogin
  } catch {
    loginAtStartup = false
  }
  const loginSupported = process.platform === 'darwin' || process.platform === 'win32'
  const toggleLoginAtStartup = (checked: boolean): void => {
    try {
      // Electron applies args only on Windows; macOS infers background from wasOpenedAtLogin in bootstrap.
      app.setLoginItemSettings(process.platform === 'win32' ? { openAtLogin: checked, args: ['--background'] } : { openAtLogin: checked })
    } catch (error: unknown) {
      console.error('Login item setting unavailable:', error)
    }
  }
  const menuItems: MenuItemConstructorOptions[] = [
    { label: '打开 Twilight Harness', click: (): void => restoreWindow(state) },
    { type: 'separator' },
    ...(loginSupported ? [{ label: '登录时启动（后台）', type: 'checkbox' as const, checked: loginAtStartup, click: (item: MenuItem): void => toggleLoginAtStartup(item.checked) }] : []),
    { type: 'separator' },
    { label: '退出', click: (): void => app.quit() },
  ]
  const menu = Menu.buildFromTemplate(menuItems)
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
