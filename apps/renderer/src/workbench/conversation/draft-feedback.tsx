import type { ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'

export const DraftFeedback = ({ imageNotice, draft }: { imageNotice: string; draft: { ready?: boolean; error: string; issues: string[]; retry: () => void } }): ReactElement => (
  <>
    {imageNotice ? <p role="status">{imageNotice}</p> : null}
    {draft.error ? (
      <p role="alert">
        {draft.error}
        <Button variant="link" onClick={draft.retry}>
          {draft.ready ? '重试保存草稿' : '重试草稿'}
        </Button>
      </p>
    ) : null}
    {draft.issues.length ? <p role="status">{draft.issues.join(' ')}</p> : null}
  </>
)
