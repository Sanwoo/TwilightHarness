import { useRef, useState, type ReactElement } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { useLocalView, runLocal } from './local-state.ts'
import { newConversation, useWorkspaceShell } from '../workbench/workspace-shell.ts'
import { workbenchNavigation } from '../workbench/workbench-state.ts'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { desktopClient } from './clients/app.ts'

/** Create a real local project using the current scope and committed revision. */
export const ProjectDialog = (): ReactElement => {
  const open = useWorkspaceShell((state): boolean => state.projectOpen)
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Dialog open={open} onOpenChange={(projectOpen: boolean): void => useWorkspaceShell.setState({ projectOpen })}>
      <DialogContent
        onOpenAutoFocus={(): void => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(event): void => {
          event.preventDefault()
          const target = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>('[data-sidebar="trigger"]')
          target?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>创建项目</DialogTitle>
          <DialogDescription>用项目组织本地文件和会话</DialogDescription>
        </DialogHeader>
        {open ? <ProjectForm /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** Keep unsaved project names local to this dialog and retain them after a failed save. */
const ProjectForm = (): ReactElement => {
  const [created, setCreated] = useState<string>()
  const [opening, setOpening] = useState(false)
  const submitting = useRef(false)
  const sessionError = useWorkspaceShell((state) => state.sessionError)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [name, setName] = useState('')
  const { snapshot, busy, error } = useLocalView(useShallow((state) => ({ snapshot: state.snapshot, busy: state.busy, error: state.error })))
  return (
    <form
      onSubmit={async (event): Promise<void> => {
        event.preventDefault()
        if (!snapshot || busy || submitting.current) return
        submitting.current = true
        setOpening(true)
        try {
          const navigation = workbenchNavigation()
          let createdId = created
          if (!createdId)
            await runLocal(async (): Promise<LocalSnapshot> => {
              const next = await desktopClient.createLocalProject({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, name: name.trim() })
              createdId = next.projects.find((project): boolean => !snapshot.projects.some((previous): boolean => previous.id === project.id))?.id
              if (createdId) setCreated(createdId)
              return next
            })
          const current = useLocalView.getState().snapshot
          if (createdId && current?.scopeId === snapshot.scopeId && current.generation === snapshot.generation && navigation === workbenchNavigation() && (await newConversation(createdId))) {
            useWorkspaceShell.setState({ projectOpen: false })
            if (pathname !== '/') void navigate('/', { viewTransition: true })
          }
        } finally {
          submitting.current = false
          setOpening(false)
        }
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-name">项目名称</FieldLabel>
          <Input id="project-name" value={name} onChange={(event): void => setName(event.target.value)} placeholder="例如：市场研究" maxLength={80} required disabled={busy || opening || !!created} />
        </Field>
        {created ? <p role="status">项目已创建</p> : null}
        {error || (created && sessionError) ? (
          <p role="alert" className="text-destructive text-sm">
            {error || sessionError}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={(): void => useWorkspaceShell.setState({ projectOpen: false })}>
            取消
          </Button>
          <Button disabled={!snapshot || busy || opening || !name.trim()}>{opening ? (created ? '正在打开…' : '正在创建…') : created ? '重试打开会话' : '创建项目'}</Button>
        </DialogFooter>
      </FieldGroup>
    </form>
  )
}
