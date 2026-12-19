import type { Resource, ResourceScope } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { useState, type ReactElement } from 'react'
import { changeResourceLayout, loadResourceSession, resourceSessionKey, tryOpenResource, type ResourceOpenFailure } from './resource-state.ts'

export const ResourceOpenButton = ({ scope, resource, children }: { scope: ResourceScope; resource: Resource; children: string }): ReactElement => {
  const [error, setError] = useState<ResourceOpenFailure | null>(null)
  const open = async (retry = false): Promise<void> => {
    await loadResourceSession(scope, retry)
    setError(tryOpenResource(scope, resource))
  }
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => void open()}>
        {children}
      </Button>
      {error ? (
        <span role="status">
          {error.message}
          {error.reason === 'layout' ? (
            <Button size="sm" variant="link" onClick={() => void open(true)}>
              重试读取布局
            </Button>
          ) : (
            <Button
              size="sm"
              variant="link"
              onClick={() => {
                changeResourceLayout(resourceSessionKey(scope), { mode: 'normal' })
                setError(null)
              }}
            >
              管理标签
            </Button>
          )}
        </span>
      ) : null}
    </>
  )
}
