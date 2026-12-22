/** Display labels for local Runtime lifecycle phases shared by execution settings views. */

import type { RuntimeStatus } from '@workspace/shared/shell'

export const runtimePhaseLabels = { starting: '正在启动', ready: '已就绪', failed: '发生错误', stopping: '正在退出' } as const satisfies Record<RuntimeStatus['phase'], string>
