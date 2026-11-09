import type { DesktopBridge } from '@workspace/contracts'

declare global {
  interface Window {
    harness?: DesktopBridge
  }
}
