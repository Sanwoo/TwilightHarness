/**
 * Module: renderer/workbench/project-settings-parts
 * Responsibility: permission grants, directory snapshots, file inventory and draft controls for a local project.
 * Boundary: presentational project sections; draft state and save action come from the project controller.
 */
import type { ReactElement } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { Draft } from '../app/session-draft.ts'
import { type LocalOutput, type LocalProject, type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Textarea } from '@workspace/ui/components/textarea'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { runLocal } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import type { ProjectCommitContext } from './project-settings-state.ts'
import { SettingsDetails } from '../settings/settings-details.tsx'
import { SettingsQuietButton, SettingsStatusLine, SettingsSwitchRow, SettingsTextButton } from '../settings/settings-feedback.tsx'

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
      <SettingsSwitchRow
        key={permission}
        id={`project-${project.id}-${permission}`}
        label={label}
        description={description}
        descriptionId={`project-${project.id}-${permission}-description`}
        checked={project.permissions[permission]}
        disabled={busy}
        onChange={(checked): void => {
          void runLocal(async (): Promise<LocalSnapshot> => desktopClient.setLocalPermissions({ ...context, permissions: { ...project.permissions, [permission]: checked } }))
        }}
      />
    ))}
  </section>
)

/** Directory authorization action plus authorized grants with snapshot import and revocation actions. */
export const ProjectGrantSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <section aria-label="目录授权" className="settings-section">
    <div className="settings-section-head">
      <h3 className="settings-section-title">目录授权</h3>
      <SettingsTextButton
        disabled={busy}
        onClick={(): void => {
          void runLocal(async (): Promise<LocalSnapshot> => desktopClient.chooseDirectory(context))
        }}
      >
        {project.folder ? '添加授权目录' : '选择项目文件夹'}
      </SettingsTextButton>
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
            <SettingsTextButton
              disabled={busy || !grant.active || !project.permissions.fileAccess || project.files.some((file): boolean => file.grantId === grant.id && file.source === 'chat-image')}
              onClick={(): void => {
                void runLocal(async (): Promise<LocalSnapshot> => desktopClient.importDirectory({ ...context, grantId: grant.id }))
              }}
            >
              导入快照
            </SettingsTextButton>
            <SettingsTextButton
              disabled={busy || !grant.active}
              onClick={(): void => {
                void runLocal(async (): Promise<LocalSnapshot> => desktopClient.revokeDirectory({ ...context, grantId: grant.id }))
              }}
              danger
            >
              撤销授权
            </SettingsTextButton>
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
  <SettingsDetails summary={`项目文件（${files.length}）`}>
    {files.length ? (
      <div className="settings-list is-flush">
        {files.map((file): ReactElement => (
          <Disclosure
            key={file.id}
            className="settings-disclosure"
            chevron="leading"
            summary={
              <>
                <span className="settings-row-name">{file.name}</span>
                <span className="settings-row-meta">
                  {file.bytes.toLocaleString()} 字节 · {file.readable ? '本机不可变快照' : '访问已关闭'}
                </span>
              </>
            }
            contentClassName="settings-disclosure-body"
          >
            v{file.version} · SHA-256 {file.hash}
          </Disclosure>
        ))}
      </div>
    ) : (
      <p className="settings-status-line">尚未导入项目文件快照。</p>
    )}
  </SettingsDetails>
)

/** Irreversible project deletion entry; the native confirmation and durable cleanup stay in main. */
export const ProjectDangerSection = ({ busy, error, onRemove }: { busy: boolean; error?: string | null | undefined; onRemove: () => void }): ReactElement => (
  <div className="settings-danger-zone">
    <Button type="button" variant="ghost" className="settings-danger-link" disabled={busy} aria-busy={busy} onClick={onRemove}>
      删除项目
    </Button>
    <p className="settings-status-line">将删除本项目的所有会话、任务、定时日程/脚本/命令/事件触发、运行历史、本地不可变产物和草稿；不会删除磁盘上的项目文件夹。</p>
    {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
  </div>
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
    <FieldLabel htmlFor={`draft-${project.id}`}>草稿内容</FieldLabel>
    <Textarea
      id={`draft-${project.id}`}
      aria-label={`${project.name}草稿`}
      value={draft.value.text}
      disabled={!reading.data || busy}
      maxLength={1000000}
      onChange={(event): void => draft.change({ text: event.target.value })}
    />
    <FieldDescription>{project.draftId ? '已有已保存版本。保存会更新当前项目草稿。' : '尚未保存。保存后会创建项目草稿版本。'}</FieldDescription>
    {reading.isError ? <p role="alert">草稿读取失败，输入已保留。</p> : !reading.data ? <Skeleton className="h-4 w-40" role="status" aria-busy="true" aria-label="正在读取草稿" /> : null}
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
        <p className="settings-status-line">已保存版本发生变化，当前修改已保留。</p>
        <div className="settings-inline-actions">
          <SettingsTextButton disabled={!reading.data || busy} onClick={() => draft.reset()}>
            载入最新内容
          </SettingsTextButton>
          <SettingsTextButton disabled={!reading.data || busy} onClick={() => draft.change({ draftId: project.draftId })}>
            保留修改并采用最新版本
          </SettingsTextButton>
        </div>
      </div>
    ) : null}
    <div className="settings-form-actions">
      <Button disabled={busy || !reading.data || conflict || draft.value.text === reading.data.text} onClick={onSave}>
        保存草稿
      </Button>
      {reading.isError ? (
        <SettingsQuietButton
          disabled={reading.isFetching}
          onClick={() => {
            void reading.refetch()
          }}
        >
          重新读取草稿
        </SettingsQuietButton>
      ) : null}
    </div>
  </>
)
