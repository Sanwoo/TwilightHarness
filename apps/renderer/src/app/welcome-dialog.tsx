import type { ReactElement } from 'react'
import { useNavigate } from 'react-router'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@workspace/ui/components/dialog'
import { useWorkspaceShell } from './workspace-shell.ts'

export const WelcomeDialog = (): ReactElement => {
  const open = useWorkspaceShell((state) => state.welcomeOpen)
  const navigate = useNavigate()
  return (
    <Dialog open={open} onOpenChange={(welcomeOpen): void => useWorkspaceShell.setState({ welcomeOpen })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>欢迎使用 Twilight Harness</DialogTitle>
          <DialogDescription>设置模型即可开始对话，也可以先进入本机工作区管理文件与会话。</DialogDescription>
        </DialogHeader>
        <Button
          onClick={(): void => {
            useWorkspaceShell.setState({ welcomeOpen: false })
            void navigate('/settings?tab=models')
          }}
        >
          设置模型
        </Button>
        <Button variant="outline" onClick={(): void => useWorkspaceShell.setState({ welcomeOpen: false })}>
          稍后设置
        </Button>
      </DialogContent>
    </Dialog>
  )
}
