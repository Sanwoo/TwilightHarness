import { useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { useLocalView, runLocal } from './local-state.ts'
import { newConversation, useWorkspaceShell } from './workspace-shell.ts'
import { workbenchNavigation } from './workbench-state.ts'
import type { LocalSnapshot } from '@workspace/contracts'

/** Create a real local project using the current scope and committed revision. */
export const ProjectDialog = (): ReactElement => {
  const open = useWorkspaceShell((state): boolean => state.projectOpen)
  return (
    <Dialog open={open} onOpenChange={(projectOpen: boolean): void => useWorkspaceShell.setState({ projectOpen })}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>创建项目</DialogTitle>
          <DialogDescription>用项目组织本地文件和会话。</DialogDescription>
        </DialogHeader>
        {open ? <ProjectForm /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** Keep unsaved project names local to this dialog and retain them after a failed save. */
const ProjectForm = (): ReactElement => {
  const [name, setName] = useState('')
  const { snapshot, busy, error } = useLocalView()
  return (
    <form
      onSubmit={(event): void => {
        event.preventDefault()
        if (!snapshot || busy) return
        const navigation = workbenchNavigation()
        let createdId: string | undefined
        void runLocal(async (): Promise<LocalSnapshot> => {
          const next = await window.harness!.createLocalProject({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, name: name.trim() })
          createdId = next.projects.find((project): boolean => !snapshot.projects.some((previous): boolean => previous.id === project.id))?.id
          return next
        }).then(async (saved: boolean): Promise<void> => {
          if (saved && createdId && navigation === workbenchNavigation() && (await newConversation(createdId))) useWorkspaceShell.setState({ projectOpen: false })
        })
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-name">项目名称</FieldLabel>
          <Input id="project-name" value={name} onChange={(event): void => setName(event.target.value)} placeholder="例如：市场研究" maxLength={80} required disabled={busy} />
        </Field>
        <Button disabled={!snapshot || busy || !name.trim()}>{busy ? '正在创建…' : '创建项目'}</Button>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </FieldGroup>
    </form>
  )
}
