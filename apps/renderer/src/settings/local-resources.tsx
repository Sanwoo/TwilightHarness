import type { FormEvent, ReactElement } from 'react'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { ExecutionSettings } from './execution-settings.tsx'
import { PluginCatalogStatus, PluginSettings } from '../plugins/plugin-runtime.tsx'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/settings.ts'
import { LocalProjectCreateForm, LocalResourcesHeader } from './local-resources-parts.tsx'
import { ProjectDisclosure } from './local-resources-project.tsx'

const projectNames = createSessionDraft<{ name: string }>()

/** Present local projects, native directory grants, immutable files and device-local settings. */
export const LocalResourcesSettings = (): ReactElement => {
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  return <ScopedLocalResourcesSettings key={scopeId ?? 'signed-out'} />
}

/** Recreate component input state on every scope transition, including unsubmitted project names. */
const ScopedLocalResourcesSettings = (): ReactElement => {
  const { snapshot, busy, error } = useLocalView()
  const nameDraft = projectNames.useDraft(snapshot, 'new', { name: '' })
  const { name } = nameDraft.value
  const setName = (name: string): void => nameDraft.change({ name })
  const createProject = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!snapshot) return
    void runLocal(async (): Promise<LocalSnapshot> => desktopClient.createLocalProject({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, name })).then(
      (saved): void => {
        if (saved) nameDraft.reset(nameDraft.value)
      },
    )
  }
  return (
    <section aria-label="本地资源" className="settings-section">
      <PluginCatalogStatus />
      <LocalResourcesHeader
        disabled={!getDesktopBridge() || busy}
        onRefresh={(): void => {
          void refreshLocalView()
        }}
      />
      {snapshot ? (
        <>
          <LocalProjectCreateForm name={name} busy={busy} onChange={setName} onSubmit={createProject} />
          {snapshot.projects.map((project) => (
            <ProjectDisclosure key={`${snapshot.scopeId}:${snapshot.generation}:${project.id}`} project={project} snapshot={snapshot} busy={busy} />
          ))}
          <div className="settings-subsections">
            <ExecutionSettings key={`execution:${snapshot.scopeId}:${snapshot.generation}`} snapshot={snapshot} busy={busy} />
            <PluginSettings />
          </div>
          <Button
            disabled={busy}
            onClick={(): void => {
              void runLocal(async (): Promise<LocalSnapshot> => desktopClient.recoverLocalStorage({ scopeId: snapshot.scopeId, generation: snapshot.generation }))
            }}
          >
            核对磁盘并恢复
          </Button>
        </>
      ) : (
        <p className="text-sm">{!getDesktopBridge() ? '在桌面应用中管理本地资源。' : error ? '工作区不可用。' : '正在读取本机工作区。'}</p>
      )}
      {error ? (
        <p role="alert" className="text-destructive text-sm break-words">
          {error}
        </p>
      ) : null}
      <p role="status" className="text-muted-foreground text-xs">
        {busy ? '正在核对与保存…' : '原始输入、目录授权与模型 Key 保存在当前电脑。默认 FakeModel；真实模式须在创建任务时单独授权。'}
      </p>
    </section>
  )
}
