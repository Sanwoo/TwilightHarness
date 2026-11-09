import type {
  ChatBridge,
  SkillBridge,
  WebBridge,
  McpBridge,
  ResourceBridge,
  BrowserBridge,
  WorkbenchBridge,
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
  NativeBridge,
  ModelBridge,
  ProfileBridge,
  LocalBridge,
  TaskBridge,
} from '../index.js'

export const channels = {
  status: 'harness:status',
  probe: 'harness:probe',
  changed: 'harness:changed',
} as const

export * from './shell-state.js'
import type { RuntimeStatus } from './shell-state.js'

export interface DesktopBridge
  extends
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
  getStatus: () => Promise<RuntimeStatus>
  startProbe: () => Promise<void>
  onStatus: (listener: (status: RuntimeStatus) => void) => () => void
}
