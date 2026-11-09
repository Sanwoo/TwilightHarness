import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { ExecutionSettings } from './execution-settings.tsx'
import { PluginSettings } from '../plugins/plugin-runtime.tsx'
import { useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import type { LocalProject, LocalSnapshot } from '@workspace/contracts'
import { refreshLocalView, runLocal, useLocalView } from '../app/local-state.ts'

/** Present local projects, native directory grants, immutable files and device-local settings. */
export const LocalResourcesSettings = (): ReactElement => {
  const scopeId = useLocalView((state): string | undefined => state.snapshot?.scopeId)
  return <ScopedLocalResourcesSettings key={scopeId ?? 'signed-out'} />
}

/** Recreate component input state on every scope transition, including unsubmitted project names. */
const ScopedLocalResourcesSettings = (): ReactElement => {
  const { snapshot, busy, error } = useLocalView()
  const [name, setName] = useState('')
  return (
    <section aria-label="本地资源" className="space-y-5 rounded-xl border p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">本地资源与设置</h2>
        <Button
          disabled={!window.harness || busy}
          onClick={(): void => {
            void refreshLocalView()
          }}
        >
          读取本地工作区
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">在本机授权目录。支持 UTF-8 md / txt / csv；每个项目最多 100 个文件、合计 50 MB，单文件最多 10 MB。</p>
      {snapshot ? (
        <>
          <form
            className="flex flex-wrap gap-3"
            onSubmit={(event): void => {
              event.preventDefault()
              void runLocal(async (): Promise<LocalSnapshot> =>
                window.harness!.createLocalProject({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, name }),
              ).then((saved): void => {
                if (saved) setName((current): string => (current === name ? '' : current))
              })
            }}
          >
            <Input aria-label="本地项目名称" value={name} maxLength={80} required onChange={(event): void => setName(event.target.value)} className="min-w-0 flex-1" />
            <Button disabled={busy}>创建本地项目</Button>
          </form>
          <ExecutionSettings key={`execution:${snapshot.scopeId}:${snapshot.generation}`} snapshot={snapshot} busy={busy} />
          <PluginSettings />
          {snapshot.projects.map((project: LocalProject): ReactElement => (
            <ProjectResources key={`${snapshot.scopeId}:${project.id}`} project={project} snapshot={snapshot} busy={busy} />
          ))}
          <Button
            disabled={busy}
            onClick={(): void => {
              void runLocal(async (): Promise<LocalSnapshot> => window.harness!.recoverLocalStorage({ scopeId: snapshot.scopeId, generation: snapshot.generation }))
            }}
          >
            核对磁盘并恢复
          </Button>
        </>
      ) : (
        <p className="text-sm">正在读取本机工作区。</p>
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

/** Edit an owned project using opaque IDs and the last acknowledged revision. */
const ProjectResources = ({ project, snapshot, busy }: { project: LocalProject; snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const [draft, setDraft] = useState('')
  const context = { scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.revision, projectId: project.id }
  return (
    <article className="space-y-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">{project.name}</h3>
        <Button
          disabled={busy}
          onClick={(): void => {
            void runLocal(async (): Promise<LocalSnapshot> => window.harness!.chooseDirectory(context))
          }}
        >
          选择授权目录
        </Button>
      </div>
      <div className="flex flex-wrap gap-4">
        {(
          [
            ['fileAccess', '文件访问'],
            ['modelSend', '模型发送'],
            ['browserAccess', '浏览器访问'],
          ] as const
        ).map(([permission, label]): ReactElement => (
          <Field key={permission} orientation="horizontal" className="w-auto">
            <Checkbox
              id={`project-${project.id}-${permission}`}
              checked={project.permissions[permission]}
              disabled={busy}
              onCheckedChange={(checked): void => {
                const allowed = checked === true
                void runLocal(async (): Promise<LocalSnapshot> => window.harness!.setLocalPermissions({ ...context, permissions: { ...project.permissions, [permission]: allowed } }))
              }}
            />
            <FieldLabel htmlFor={`project-${project.id}-${permission}`}>{label}</FieldLabel>
          </Field>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">各项授权独立。模型执行需在任务中明确选择；浏览器开启并获得浏览器与文件授权后可访问真实网站，登录和验证码由本机用户接管。</p>
      {project.grants.map((grant): ReactElement => (
        <div key={grant.id} className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            {grant.name} · {grant.active ? '已授权' : '已撤销'}
          </span>
          <Button
            disabled={busy || !grant.active || !project.permissions.fileAccess || project.files.some((file): boolean => file.grantId === grant.id && file.source === 'chat-image')}
            onClick={(): void => {
              void runLocal(async (): Promise<LocalSnapshot> => window.harness!.importDirectory({ ...context, grantId: grant.id }))
            }}
          >
            导入快照
          </Button>
          <Button
            disabled={busy || !grant.active}
            onClick={(): void => {
              void runLocal(async (): Promise<LocalSnapshot> => window.harness!.revokeDirectory({ ...context, grantId: grant.id }))
            }}
          >
            撤销授权
          </Button>
        </div>
      ))}
      <ul className="space-y-2 text-sm">
        {project.files.map((file): ReactElement => (
          <li key={file.id} className="break-words">
            {file.name} · {file.bytes.toLocaleString()} 字节 · v{file.version} · {file.readable ? '本机不可变快照' : '访问已关闭'}
            <span className="text-muted-foreground block text-xs">SHA-256 {file.hash}</span>
          </li>
        ))}
      </ul>
      <Field>
        <FieldLabel htmlFor={`draft-${project.id}`}>项目草稿{project.draftId ? '（已有已保存版本）' : ''}</FieldLabel>
        <Textarea id={`draft-${project.id}`} aria-label={`${project.name}草稿`} value={draft} maxLength={1000000} onChange={(event): void => setDraft(event.target.value)} className="min-h-24" />
      </Field>
      <Button
        disabled={busy}
        onClick={(): void => {
          void runLocal(async (): Promise<LocalSnapshot> => window.harness!.saveDraft({ ...context, text: draft }))
        }}
      >
        保存草稿
      </Button>
    </article>
  )
}
