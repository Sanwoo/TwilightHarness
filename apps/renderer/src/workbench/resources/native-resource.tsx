/** Native application resource panel using the real main/preload session shared with native tools. */

import type { ReactElement } from 'react'
import type { ResourceScope } from '@workspace/shared/resources'
import { useResourceAccess } from './resource-catalog.ts'
import { useNativeResourceController } from './native-resource-state.ts'
import {
  NativeActionPanel,
  NativeApplicationField,
  NativeAuthorizationSummary,
  NativeErrorNotice,
  NativeHeader,
  NativeObservationPanel,
  NativeScreenshotPanel,
  NativeSessionButtons,
  NativeStatusNotice,
} from './native-resource-parts.tsx'

/** Re-key the native session whenever scope or resource access changes. */
export const NativeResource = (props: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const access = useResourceAccess(props.scope.projectId)
  return <NativePanel key={JSON.stringify([props.scope, access])} {...props} />
}

const NativePanel = ({ scope, visible }: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const controller = useNativeResourceController({ scope, visible })
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <NativeHeader />
      <NativeApplicationField controller={controller} />
      <NativeSessionButtons controller={controller} />
      <NativeAuthorizationSummary controller={controller} />
      {controller.observed ? <NativeObservationPanel controller={controller} /> : null}
      {controller.observed ? <NativeScreenshotPanel controller={controller} /> : null}
      <NativeActionPanel controller={controller} />
      <NativeStatusNotice controller={controller} />
      <NativeErrorNotice controller={controller} />
    </div>
  )
}
