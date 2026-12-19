/**
 * Module: renderer/settings/local-resources-project-parts
 * Responsibility: permission grants, directory snapshots, file inventory and draft controls for a local project.
 * Boundary: presentational project sections; draft state and save action come from the project controller.
 */
import type { ReactElement } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { Draft } from '../app/session-draft.ts'
import { type LocalOutput, type LocalProject, type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { runLocal } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import type { ProjectCommitContext } from './local-resources-project-state.ts'

const permissionFields = [
  ['fileAccess', '文件访问'],
  ['modelSend', '模型发送'],
  ['browserAccess', '浏览器访问'],
] as const

/** Directory authorization action plus independent model, file and browser permissions for a project. */
export const ProjectPermissionSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Button
        disabled={busy}
        onClick={(): void => {
          void runLocal(async (): Promise<LocalSnapshot> => desktopClient.chooseDirectory(context))
        }}
      >
        选择授权目录
      </Button>
    </div>
    <div className="flex flex-wrap gap-4">
      {permissionFields.map(([permission, label]): ReactElement => (
        <Field key={permission} orientation="horizontal" className="w-auto">
          <Checkbox
            id={`project-${project.id}-${permission}`}
            checked={project.permissions[permission]}
            disabled={busy}
            onCheckedChange={(checked): void => {
              const allowed = checked === true
              void runLocal(async (): Promise<LocalSnapshot> => desktopClient.setLocalPermissions({ ...context, permissions: { ...project.permissions, [permission]: allowed } }))
            }}
          />
          <FieldLabel htmlFor={`project-${project.id}-${permission}`}>{label}</FieldLabel>
        </Field>
      ))}
    </div>
    <p className="text-muted-foreground text-xs">各项授权独立。模型执行需在任务中明确选择；浏览器开启并获得浏览器与文件授权后可访问真实网站，登录和验证码由本机用户接管。</p>
  </>
)

/** Authorized directory grants with snapshot import and revocation actions. */
export const ProjectGrantList = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <>
    {project.grants.map((grant): ReactElement => (
      <div key={grant.id} className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          {grant.name} · {grant.active ? '已授权' : '已撤销'}
        </span>
        <Button
          disabled={busy || !grant.active || !project.permissions.fileAccess || project.files.some((file): boolean => file.grantId === grant.id && file.source === 'chat-image')}
          onClick={(): void => {
            void runLocal(async (): Promise<LocalSnapshot> => desktopClient.importDirectory({ ...context, grantId: grant.id }))
          }}
        >
          导入快照
        </Button>
        <Button
          disabled={busy || !grant.active}
          onClick={(): void => {
            void runLocal(async (): Promise<LocalSnapshot> => desktopClient.revokeDirectory({ ...context, grantId: grant.id }))
          }}
        >
          撤销授权
        </Button>
      </div>
    ))}
  </>
)

/** Read-only inventory of imported project files with checksum disclosure. */
export const ProjectFileList = ({ files }: { files: LocalProject['files'] }): ReactElement => (
  <ul className="flex flex-col gap-2 text-sm">
    {files.map((file): ReactElement => (
      <li key={file.id} className="break-words">
        {file.name} · {file.bytes.toLocaleString()} 字节 · {file.readable ? '本机不可变快照' : '访问已关闭'}
        <details className="text-muted-foreground text-xs">
          <summary>文件校验信息</summary>
          <p className="break-all">
            v{file.version} · SHA-256 {file.hash}
          </p>
        </details>
      </li>
    ))}
  </ul>
)

type ProjectDraft = Draft<{ text: string; draftId: string | null }>

/** Editable project draft textarea with loading and read-failure feedback. */
export const ProjectDraftField = ({
  project,
  draft,
  reading,
  busy,
}: {
  project: LocalProject
  draft: ProjectDraft
  reading: UseQueryResult<LocalOutput<'loadDraft'>>
  busy: boolean
}): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`draft-${project.id}`}>项目草稿{project.draftId ? '（已有已保存版本）' : ''}</FieldLabel>
      <Textarea
        id={`draft-${project.id}`}
        aria-label={`${project.name}草稿`}
        value={draft.value.text}
        disabled={!reading.data || busy}
        maxLength={1000000}
        onChange={(event): void => draft.change({ text: event.target.value })}
        className="min-h-24"
      />
    </Field>
    {reading.isError ? <p role="alert">草稿读取失败，输入已保留。</p> : !reading.data ? <p role="status">正在读取草稿…</p> : null}
  </>
)

/** Conflict resolution, save and retry actions for the project draft. */
export const ProjectDraftControls = ({
  project,
  draft,
  reading,
  busy,
  conflict,
  onSave,
}: {
  project: LocalProject
  draft: ProjectDraft
  reading: UseQueryResult<LocalOutput<'loadDraft'>>
  busy: boolean
  conflict: boolean
  onSave: () => void
}): ReactElement => (
  <>
    {conflict ? (
      <div className="flex flex-wrap items-center gap-2" role="status">
        <p>已保存版本发生变化，当前修改已保留。</p>
        <Button variant="outline" disabled={!reading.data} onClick={() => draft.reset()}>
          载入最新内容
        </Button>
        <Button variant="outline" disabled={!reading.data} onClick={() => draft.change({ draftId: project.draftId })}>
          保留修改并采用最新版本
        </Button>
      </div>
    ) : null}
    <Button disabled={busy || !reading.data || conflict || draft.value.text === reading.data.text} onClick={onSave}>
      保存草稿
    </Button>
    {reading.isError ? (
      <Button
        variant="outline"
        disabled={reading.isFetching}
        onClick={() => {
          void reading.refetch()
        }}
      >
        {reading.isFetching ? '正在读取…' : '重新读取草稿'}
      </Button>
    ) : null}
  </>
)
