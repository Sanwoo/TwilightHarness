import type { ResourceScope } from '@workspace/shared/resources'
import type { ReactElement } from 'react'
import { useResourceAccess } from './resource-catalog.ts'
import { useForgePanelModel } from './forge-panel-model.ts'
import { ForgePanelContent } from './forge-panel-view.tsx'

/** A static resource slot owns its subscription only while visible; no model request is used for polling. */
export const ForgePanel = ({ scope, visible }: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const access = useResourceAccess(scope.projectId)
  return <ForgePanelView key={JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId, access])} scope={scope} visible={visible} access={access} />
}

/** Bind the mounted Forge panel to its authority identity and present the model. */
const ForgePanelView = ({ scope, visible, access }: { scope: ResourceScope; visible: boolean; access: string }): ReactElement => {
  const model = useForgePanelModel(scope, visible, access)
  return <ForgePanelContent scope={scope} model={model} />
}
