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
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { ChevronRight } from 'lucide-react'
import { runLocal } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import type { ProjectCommitContext } from './local-resources-project-state.ts'

const permissionFields = [
  ['fileAccess', '文件访问', '允许读取授权目录中的项目文件'],
  ['modelSend', '模型发送', '允许将选中的文件内容发送给模型'],
  ['browserAccess', '浏览器访问', '允许访问真实网站并使用浏览器能力'],
] as const

/** Independent file, model-send and browser permissions for a project. */
export const ProjectPermissionSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <section aria-label="项目权限" className="settings-section">
    <h3 className="settings-section-title">权限</h3>
    {permissionFields.map(([permission, label, description]): ReactElement => (
      <div key={permission} className="settings-item-row">
        <span className="settings-item-copy">
          <label className="settings-row-name" htmlFor={`project-${project.id}-${permission}`}>
            {label}
          </label>
          <span className="settings-item-desc">{description}</span>
        </span>
        <Checkbox
          id={`project-${project.id}-${permission}`}
          aria-label={label}
          className="settings-switch"
          checked={project.permissions[permission]}
          disabled={busy}
          onCheckedChange={(checked): void => {
            const allowed = checked === true
            void runLocal(async (): Promise<LocalSnapshot> => desktopClient.setLocalPermissions({ ...context, permissions: { ...project.permissions, [permission]: allowed } }))
          }}
        />
      </div>
    ))}
    <p className="settings-status-line">各项授权独立。模型执行需在任务中明确选择；浏览器开启并获得浏览器与文件授权后可访问真实网站，登录和验证码由本机用户接管。</p>
  </section>
)

/** Directory authorization action plus authorized grants with snapshot import and revocation actions. */
export const ProjectGrantSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <section aria-label="目录授权" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">目录授权</h3>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="settings-text-action"
        disabled={busy}
        onClick={(): void => {
          void runLocal(async (): Promise<LocalSnapshot> => desktopClient.chooseDirectory(context))
        }}
      >
        {project.folder ? '添加授权目录' : '选择项目文件夹'}
      </Button>
    </div>
    {!project.folder ? <p className="settings-status-line">尚未关联项目文件夹。</p> : null}
    {project.grants.length ? (
      project.grants.map((grant): ReactElement => (
        <div key={grant.id} className="settings-item-row">
          <span className="settings-item-copy">
            <span className="settings-row-name">{grant.name}</span>
            <span className="settings-row-meta">{grant.active ? '已授权' : '已撤销'}</span>
          </span>
          <span className="settings-row-actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="settings-text-action"
              disabled={busy || !grant.active || !project.permissions.fileAccess || project.files.some((file): boolean => file.grantId === grant.id && file.source === 'chat-image')}
              onClick={(): void => {
                void runLocal(async (): Promise<LocalSnapshot> => desktopClient.importDirectory({ ...context, grantId: grant.id }))
              }}
            >
              导入快照
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="settings-text-action is-danger"
              disabled={busy || !grant.active}
              onClick={(): void => {
                void runLocal(async (): Promise<LocalSnapshot> => desktopClient.revokeDirectory({ ...context, grantId: grant.id }))
              }}
            >
              撤销授权
            </Button>
          </span>
        </div>
      ))
    ) : (
      <p className="settings-status-line">尚未添加授权目录。</p>
    )}
  </section>
)

/** Read-only inventory of imported project files with checksum disclosure. */
export const ProjectFileSection = ({ files }: { files: LocalProject['files'] }): ReactElement => (
  <section aria-label="项目文件" className="settings-section">
    <h3 className="settings-section-title">文件</h3>
    {files.length ? (
      <div className="settings-list">
        {files.map((file): ReactElement => (
          <details key={file.id} className="settings-disclosure">
            <summary>
              <ChevronRight aria-hidden="true" />
              <span className="settings-row-name">{file.name}</span>
              <span className="settings-row-meta">
                {file.bytes.toLocaleString()} 字节 · {file.readable ? '本机不可变快照' : '访问已关闭'}
              </span>
            </summary>
            <div className="settings-disclosure-body">
              v{file.version} · SHA-256 {file.hash}
            </div>
          </details>
        ))}
      </div>
    ) : (
      <p className="settings-status-line">尚未导入项目文件快照。</p>
    )}
  </section>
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
  <Field className="settings-field">
    <FieldLabel htmlFor={`draft-${project.id}`}>项目草稿</FieldLabel>
    <Textarea
      id={`draft-${project.id}`}
      aria-label={`${project.name}草稿`}
      value={draft.value.text}
      disabled={!reading.data || busy}
      maxLength={1000000}
      onChange={(event): void => draft.change({ text: event.target.value })}
    />
    <FieldDescription>{project.draftId ? '已有已保存版本。保存会更新当前项目草稿。' : '尚未保存。保存后会创建项目草稿版本。'}</FieldDescription>
    {reading.isError ? <p role="alert">草稿读取失败，输入已保留。</p> : !reading.data ? <p role="status">正在读取草稿…</p> : null}
  </Field>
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
      <div role="status">
        <p>已保存版本发生变化，当前修改已保留。</p>
        <div className="settings-inline-actions">
          <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!reading.data || busy} onClick={() => draft.reset()}>
            载入最新内容
          </Button>
          <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!reading.data || busy} onClick={() => draft.change({ draftId: project.draftId })}>
            保留修改并采用最新版本
          </Button>
        </div>
      </div>
    ) : null}
    <div className="settings-form-actions">
      <Button disabled={busy || !reading.data || conflict || draft.value.text === reading.data.text} onClick={onSave}>
        保存草稿
      </Button>
      {reading.isError ? (
        <Button
          type="button"
          variant="ghost"
          className="settings-quiet-action"
          disabled={reading.isFetching}
          onClick={() => {
            void reading.refetch()
          }}
        >
          {reading.isFetching ? '正在读取…' : '重新读取草稿'}
        </Button>
      ) : null}
    </div>
  </>
)
