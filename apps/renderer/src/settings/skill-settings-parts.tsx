/** Presentational header, workspace picker, root form and root list for Skills settings. */

import type { ReactElement } from 'react'
import type { LocalSnapshot } from '@workspace/shared/shell'
import type { SkillRoot, SkillSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Switch } from '@workspace/ui/components/switch'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectItem } from '@workspace/ui/components/select'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { SettingsTextButton, SettingsQuietButton } from './settings-feedback.tsx'

interface SkillRootFormProps {
  settings: SkillSettings | null
  busy: boolean
  conflict: boolean
  editing: string | null
  path: string
  scope: 'user' | 'workspace'
  projectId: string
  onPathChange: (path: string) => void
  onScopeChange: (scope: 'user' | 'workspace') => void
  onSubmit: () => void
  onCancelEdit: () => void
}

/** Header plus explicit refresh action for the Skills panel. */
export const SkillSettingsHeader = ({ local, busy, refresh }: { local: LocalSnapshot | null; busy: boolean; refresh: () => Promise<void> }): ReactElement => (
  <div className="settings-section-head">
    <h3 className="settings-section-title">Skills</h3>
    <SettingsTextButton
      disabled={!local || busy}
      onClick={(): void => {
        void refresh()
      }}
    >
      刷新 Skills
    </SettingsTextButton>
  </div>
)

/** Workspace scope selector for the catalog and root editor. */
export const SkillWorkspaceSelect = ({
  local,
  projectId,
  busy,
  onProjectChange,
  onLoadedFileClear,
}: {
  local: LocalSnapshot | null
  projectId: string
  busy: boolean
  onProjectChange: (projectId: string) => void
  onLoadedFileClear: () => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="skills-workspace">查看工作区</FieldLabel>
    <SelectControl
      id="skills-workspace"
      ariaLabel="Skills 工作区"
      value={projectId || 'user'}
      disabled={busy}
      onValueChange={(value): void => {
        onProjectChange(value === 'user' ? '' : value)
        onLoadedFileClear()
      }}
    >
      <SelectItem value="user">仅用户级与内置 Skills</SelectItem>
      {local?.projects.map((project) => (
        <SelectItem key={project.id} value={project.id}>
          {project.name}
        </SelectItem>
      ))}
    </SelectControl>
  </Field>
)

/** Root path and scope editor with save and cancel controls. */
export const SkillRootForm = ({ settings, busy, conflict, editing, path, scope, projectId, onPathChange, onScopeChange, onSubmit, onCancelEdit }: SkillRootFormProps): ReactElement => (
  <form
    onSubmit={(event): void => {
      event.preventDefault()
      onSubmit()
    }}
  >
    <div className="settings-fields">
      <div className="settings-field-grid">
        <Field className="settings-field">
          <FieldLabel htmlFor="skill-root-path">Skill 根绝对路径</FieldLabel>
          <Input id="skill-root-path" value={path} required maxLength={4096} disabled={busy || !settings} onChange={(event): void => onPathChange(event.target.value)} placeholder="/path/to/skills" />
        </Field>
        <Field className="settings-field">
          <FieldLabel htmlFor="skill-root-scope">Skill 根级别</FieldLabel>
          <SelectControl
            id="skill-root-scope"
            ariaLabel="Skill 根级别"
            value={scope}
            disabled={busy}
            options={[
              { value: 'user', label: '用户级' },
              { value: 'workspace', label: '当前工作区' },
            ]}
            onValueChange={(value): void => onScopeChange(value as 'user' | 'workspace')}
          />
        </Field>
      </div>
      <div className="settings-form-actions" style={{ marginTop: 0 }}>
        <Button disabled={!settings || busy || conflict || !path.trim() || (scope === 'workspace' && !projectId) || (!editing && !!settings && settings.roots.length >= 32)}>
          {editing ? '保存根路径' : '添加 Skill 根'}
        </Button>
        {editing ? (
          <SettingsQuietButton disabled={busy} onClick={onCancelEdit}>
            取消编辑
          </SettingsQuietButton>
        ) : null}
      </div>
    </div>
  </form>
)

/** One configured Skills root with enable, edit and remove controls. */
export const SkillRootItem = ({
  root,
  local,
  busy,
  onToggle,
  onEdit,
  onRemove,
}: {
  root: SkillRoot
  local: LocalSnapshot | null
  busy: boolean
  onToggle: (rootId: string, enabled: boolean) => void
  onEdit: (root: SkillRoot) => void
  onRemove: (rootId: string) => void
}): ReactElement => (
  <li className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name break-all">{root.path}</span>
      <span className="settings-item-desc">{root.scope === 'user' ? '用户级' : (local?.projects.find((project) => project.id === root.projectId)?.name ?? '工作区不可用')}</span>
    </span>
    <span className="settings-row-actions">
      <Switch aria-label={`启用 ${root.path}`} checked={root.enabled} disabled={busy} onCheckedChange={(checked): void => onToggle(root.id, checked)} />
      <SettingsTextButton disabled={busy} onClick={(): void => onEdit(root)}>
        编辑
      </SettingsTextButton>
      <SettingsTextButton disabled={busy} onClick={(): void => onRemove(root.id)} danger>
        移除
      </SettingsTextButton>
    </span>
  </li>
)

/** Configured Skills roots list with empty-safe rendering. */
export const SkillRootList = ({
  settings,
  local,
  busy,
  onToggle,
  onEdit,
  onRemove,
}: {
  settings: SkillSettings | null
  local: LocalSnapshot | null
  busy: boolean
  onToggle: (rootId: string, enabled: boolean) => void
  onEdit: (root: SkillRoot) => void
  onRemove: (rootId: string) => void
}): ReactElement =>
  settings?.roots.length ? (
    <ul className="settings-list" style={{ listStyle: 'none', padding: 0 }}>
      {settings.roots.map((root) => (
        <SkillRootItem key={root.id} root={root} local={local} busy={busy} onToggle={onToggle} onEdit={onEdit} onRemove={onRemove} />
      ))}
    </ul>
  ) : (
    <p className="settings-status-line">尚未添加 Skills 根目录。</p>
  )
