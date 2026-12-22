/** Presentational header, workspace picker, root form and root list for Skills settings. */

import type { ReactElement } from 'react'
import type { LocalSnapshot } from '@workspace/shared/shell'
import type { SkillRoot, SkillSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'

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
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="settings-text-action"
      disabled={!local || busy}
      onClick={(): void => {
        void refresh()
      }}
    >
      刷新 Skills
    </Button>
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
    <Select
      value={projectId || 'user'}
      disabled={busy}
      onValueChange={(value): void => {
        onProjectChange(value === 'user' ? '' : value)
        onLoadedFileClear()
      }}
    >
      <SelectTrigger id="skills-workspace" aria-label="Skills 工作区">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="user">仅用户级与内置 Skills</SelectItem>
          {local?.projects.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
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
          <Select value={scope} disabled={busy} onValueChange={(value): void => onScopeChange(value as 'user' | 'workspace')}>
            <SelectTrigger id="skill-root-scope" aria-label="Skill 根级别">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="user">用户级</SelectItem>
                <SelectItem value="workspace">当前工作区</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="settings-form-actions" style={{ marginTop: 0 }}>
        <Button disabled={!settings || busy || conflict || !path.trim() || (scope === 'workspace' && !projectId) || (!editing && !!settings && settings.roots.length >= 32)}>
          {editing ? '保存根路径' : '添加 Skill 根'}
        </Button>
        {editing ? (
          <Button type="button" variant="ghost" className="settings-quiet-action" disabled={busy} onClick={onCancelEdit}>
            取消编辑
          </Button>
        ) : null}
      </div>
    </div>
  </form>
)

/** One configured Skills root with enable, edit and remove controls. */
const SkillRootItem = ({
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
      <Checkbox aria-label={`启用 ${root.path}`} className="settings-switch" checked={root.enabled} disabled={busy} onCheckedChange={(checked): void => onToggle(root.id, checked === true)} />
      <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={busy} onClick={(): void => onEdit(root)}>
        编辑
      </Button>
      <Button type="button" variant="ghost" size="sm" className="settings-text-action is-danger" disabled={busy} onClick={(): void => onRemove(root.id)}>
        移除
      </Button>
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
