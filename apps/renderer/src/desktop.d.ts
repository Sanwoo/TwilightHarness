import type { DesktopBridge } from '@workspace/shared'

declare global {
  interface Window {
    harness?: DesktopBridge
  }
}
