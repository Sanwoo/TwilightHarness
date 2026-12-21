import type { ProcessBridge, JobBridge, WorkflowBridge } from '../capabilities/index.js'
import type { SkillBridge, WebBridge, McpBridge, BrowserBridge, PluginBridge, RuntimeResourcesBridge, ForgeBridge, SpeechBridge, NativeBridge, ModelBridge } from '../capabilities/index.js'
import type { ScheduleBridge } from '../schedules/index.js'
import type { ChatBridge, WorktreeBridge } from '../sessions/index.js'
import type { ResourceBridge, WorkbenchBridge } from '../resources/index.js'
import type { OperationApprovalBridge, TeamBridge, TaskBridge } from '../tasks/index.js'
import type { ProfileBridge } from './profile.js'
import type { LocalBridge } from './local.js'
import type { QuitBridge } from './quit.js'
import type { RuntimeStatus } from './shell-state.js'
import type { DesktopTestHarnessBridge } from './test-harness.js'

export const channels = {
  status: 'harness:status',
  probe: 'harness:probe',
  changed: 'harness:changed',
} as const

export * from './shell-state.js'

export interface DesktopBridge
  extends
    QuitBridge,
    ModelBridge,
    WebBridge,
    McpBridge,
    ChatBridge,
    SkillBridge,
    ResourceBridge,
    BrowserBridge,
    WorkbenchBridge,
    ProfileBridge,
    LocalBridge,
    TaskBridge,
    PluginBridge,
    OperationApprovalBridge,
    RuntimeResourcesBridge,
    ProcessBridge,
    JobBridge,
    WorkflowBridge,
    TeamBridge,
    ScheduleBridge,
    WorktreeBridge,
    ForgeBridge,
    SpeechBridge,
    NativeBridge {
  readonly initialTheme: 'light' | 'dark' | 'system'
  getStatus: () => Promise<RuntimeStatus>
  startProbe: () => Promise<void>
  onStatus: (listener: (status: RuntimeStatus) => void) => () => void
  /** Present only when the separately built test harness preload is mounted. */
  readonly testHarness?: DesktopTestHarnessBridge
}
