import type { DesktopBridge } from '@workspace/shared/shell'

declare global {
  interface Window {
    harness?: DesktopBridge
  }
}
