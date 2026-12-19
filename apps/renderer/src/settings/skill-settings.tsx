/** Local settings panel for managing Skills roots, catalog browsing and previews. */

import type { ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { SkillCatalogSection } from './skill-catalog-section.tsx'
import { SkillPreviewSection } from './skill-preview-section.tsx'
import { useSkillSettingsController } from './skill-settings-state.ts'
import { SkillRootForm, SkillRootList, SkillSettingsHeader, SkillWorkspaceSelect } from './skill-settings-parts.tsx'

/** Coordinate Skills roots, catalog browsing and file preview state. */
export const SkillSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const controller = useSkillSettingsController(bridge)
  const { local, settings, loaded, readError, catalog, busy, error, draft, editing, file, path, scope, projectId, conflict } = controller
  const { refresh, submitRoot, toggleRoot, editRoot, cancelEdit, removeRoot, read, setProjectId, setPath, setScope, setFile, setLoadedFile } = controller
  return (
    <section aria-label="Skills 设置" className="flex min-w-0 flex-col gap-4">
      <SkillSettingsHeader local={local} busy={busy} refresh={refresh} />
      <SkillWorkspaceSelect local={local} projectId={projectId} busy={busy} onProjectChange={setProjectId} onLoadedFileClear={() => setLoadedFile(null)} />
      <p className="text-muted-foreground text-xs">根目录仅授权 Skill 文本读取。工作区根优先于内置 Skills，用户根随后；同级按根顺序和文件名选择同名项。内容不授予执行或安装权限。</p>
      {conflict ? <DraftConflict disabled={busy} reload={() => draft.reset()} rebase={() => draft.change({ revision: settings!.revision })} /> : null}
      <SkillRootForm
        settings={settings}
        busy={busy}
        conflict={conflict}
        editing={editing}
        path={path}
        scope={scope}
        projectId={projectId}
        onPathChange={setPath}
        onScopeChange={setScope}
        onSubmit={submitRoot}
        onCancelEdit={cancelEdit}
      />
      <SkillRootList settings={settings} local={local} busy={busy} onToggle={toggleRoot} onEdit={editRoot} onRemove={removeRoot} />
      <SkillCatalogSection
        catalog={catalog}
        busy={busy}
        onRead={(name): void => {
          void read(name)
        }}
      />
      <SkillPreviewSection
        loaded={loaded}
        file={file}
        busy={busy}
        onFileChange={setFile}
        onRead={(name, target): void => {
          void read(name, target)
        }}
      />
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm">
          {error || readError}
        </p>
      ) : null}
    </section>
  )
}
