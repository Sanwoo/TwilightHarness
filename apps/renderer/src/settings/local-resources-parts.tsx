/**
 * Module: renderer/settings/local-resources-parts
 * Responsibility: local project inventory and speech entry on the local resources home view.
 * Boundary: presentational home view; workspace state and actions stay in LocalResourcesSettings.
 */
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import type { ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { getDesktopBridge } from '../app/clients/settings.ts'
import { SettingsLoadingSkeleton, SettingsStatusLine, SettingsTextButton } from './settings-feedback.tsx'
import { SettingsListRow } from './settings-list-row.tsx'

const ProjectInventorySection = ({
  snapshot,
  error,
  busy,
  notice,
  onOpenProjectFolder,
  onOpenProject,
}: {
  snapshot: LocalSnapshot | null
  error: string | null
  busy: boolean
  notice: string
  onOpenProjectFolder: () => void
  onOpenProject: (project: LocalProject) => void
}): ReactElement => (
  <section aria-label="项目" className="settings-section">
    <div className="settings-section-head">
      <h2 className="settings-section-title">项目</h2>
      <SettingsTextButton disabled={!getDesktopBridge() || busy} onClick={onOpenProjectFolder}>
        打开项目文件夹
      </SettingsTextButton>
    </div>
    {notice ? <SettingsStatusLine>{notice}</SettingsStatusLine> : null}
    {snapshot ? (
      snapshot.projects.length ? (
        <div className="settings-list">
          {snapshot.projects.map((project) => (
            <SettingsListRow
              key={project.id}
              onSelect={(): void => onOpenProject(project)}
              content={
                <>
                  <span className="settings-row-name">{project.name}</span>
                  <span className="settings-row-meta">
                    {project.folder ? '已授权' : '未关联文件夹'} · {project.grants.length} 个目录 · {project.files.length} 个文件
                  </span>
                </>
              }
            />
          ))}
        </div>
      ) : (
        <p className="settings-status-line">尚未关联项目文件夹。打开项目文件夹以创建或关联本机项目。</p>
      )
    ) : !getDesktopBridge() ? (
      <p className="settings-status-line">在桌面应用中管理本地资源。</p>
    ) : (
      <SettingsLoadingSkeleton label="正在读取本机工作区。" rows={2} />
    )}
    {error ? <SettingsStatusLine error>{error}</SettingsStatusLine> : null}
  </section>
)

const LocalFeatureSection = ({ speechSummary, onOpenSpeech }: { speechSummary: string | null; onOpenSpeech: () => void }): ReactElement => (
  <section aria-label="本地功能" className="settings-section">
    <h2 className="settings-section-title">本地功能</h2>
    <div className="settings-list">
      <SettingsListRow
        onSelect={onOpenSpeech}
        content={
          <>
            <span className="settings-row-name">本地语音输入</span>
            {speechSummary ? <span className="settings-row-meta">{speechSummary}</span> : <Skeleton className="h-3 w-28" role="status" aria-busy="true" aria-label="正在读取语音资源" />}
          </>
        }
      />
    </div>
  </section>
)

interface LocalResourcesHomeProps {
  snapshot: LocalSnapshot | null
  error: string | null
  busy: boolean
  notice: string
  speechSummary: string | null
  onOpenProjectFolder: () => void
  onOpenProject: (project: LocalProject) => void
  onOpenSpeech: () => void
}

/** Local projects and speech entry in the shared single-column settings language. */
export const LocalResourcesHome = (props: LocalResourcesHomeProps): ReactElement => (
  <section aria-label="本地资源" className="settings-view">
    <ProjectInventorySection
      snapshot={props.snapshot}
      error={props.error}
      busy={props.busy}
      notice={props.notice}
      onOpenProjectFolder={props.onOpenProjectFolder}
      onOpenProject={props.onOpenProject}
    />
    <LocalFeatureSection speechSummary={props.speechSummary} onOpenSpeech={props.onOpenSpeech} />
  </section>
)
