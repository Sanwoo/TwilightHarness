import type { ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'
import { useWorkspaceShell } from '../workbench/workspace-shell.ts'

export const WelcomeDialog = (): ReactElement => {
  const open = useWorkspaceShell((state) => state.welcomeOpen)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return (
    <Dialog open={open} onOpenChange={(welcomeOpen): void => useWorkspaceShell.setState({ welcomeOpen })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>连接模型</DialogTitle>
          <DialogDescription>连接真实模型后即可开始任务；也可以先浏览本地文件和历史记录。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={(): void => useWorkspaceShell.setState({ welcomeOpen: false })}>
            稍后设置
          </Button>
          <Button
            onClick={(): void => {
              useWorkspaceShell.setState({ welcomeOpen: false })
              void navigate('/settings?tab=models', { viewTransition: pathname !== '/settings' })
            }}
          >
            配置模型
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
