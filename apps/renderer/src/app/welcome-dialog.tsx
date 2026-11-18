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
          <DialogTitle>设置 Twilight Harness</DialogTitle>
          <DialogDescription>可以立即用模拟模式开始任务，或连接真实模型。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={(): void => useWorkspaceShell.setState({ welcomeOpen: false })}>
            使用模拟模式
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
