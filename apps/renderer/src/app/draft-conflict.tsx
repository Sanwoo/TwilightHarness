import type { ReactElement } from 'react'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'

export const DraftConflict = ({ reload, rebase, disabled: disabledInput }: { reload: () => void; rebase: () => void; disabled?: boolean }): ReactElement => {
  const disabled = disabledInput === undefined ? false : disabledInput
  return (
    <Alert role="status">
      <AlertDescription>
        <p>已保存版本发生变化，当前修改已保留。</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={disabled} onClick={reload}>
            载入最新内容
          </Button>
          <Button type="button" variant="outline" disabled={disabled} onClick={rebase}>
            保留修改并采用最新版本
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
