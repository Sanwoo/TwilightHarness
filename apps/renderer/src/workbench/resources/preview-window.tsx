import { Button } from '@workspace/ui/components/button'
import type { ReactElement, ReactNode } from 'react'

/** Shared status/action surface for HTML and PDF documents opened by main in a no-bridge window. */
export const PreviewWindowButton = ({ busy, onOpen }: { busy: boolean; onOpen: () => void }): ReactElement => (
  <Button size="sm" disabled={busy} onClick={onOpen}>
    在安全预览窗口打开
  </Button>
)

export const PreviewWindowStatus = ({ children, className: classNameInput }: { children: ReactNode; className?: string }): ReactElement => {
  const className = classNameInput === undefined ? 'text-xs' : classNameInput
  return (
    <p role="status" className={`text-muted-foreground ${className}`}>
      {children}
    </p>
  )
}
