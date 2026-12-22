/**
 * Module: renderer/settings/local-resources-parts
 * Responsibility: local project inventory, speech entry and storage recovery controls on the local resources home view.
 * Boundary: presentational home view; workspace state and actions stay in LocalResourcesSettings.
 */
import type { LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ReactElement } from 'react'
import { getDesktopBridge } from '../app/clients/settings.ts'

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
      <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!getDesktopBridge() || busy} onClick={onOpenProjectFolder}>
        打开项目文件夹
      </Button>
    </div>
    {notice ? (
      <p role="status" className="settings-status-line">
        {notice}
      </p>
    ) : null}
    {snapshot ? (
      snapshot.projects.length ? (
        <div className="settings-list">
          {snapshot.projects.map((project) => (
            <button key={project.id} type="button" className="settings-list-row" onClick={(): void => onOpenProject(project)}>
              <span className="settings-row-copy">
                <span className="settings-row-name">{project.name}</span>
                <span className="settings-row-meta">
                  {project.folder ? '已授权' : '未关联文件夹'} · {project.grants.length} 个目录 · {project.files.length} 个文件
                </span>
              </span>
              <ChevronRight aria-hidden="true" className="settings-row-chevron" />
            </button>
          ))}
        </div>
      ) : (
        <p className="settings-status-line">尚未关联项目文件夹。打开项目文件夹以创建或关联本机项目。</p>
      )
    ) : (
      <p className="settings-status-line">{!getDesktopBridge() ? '在桌面应用中管理本地资源。' : '正在读取本机工作区。'}</p>
    )}
    {error ? (
      <p role="alert" className="settings-status-line is-error">
        {error}
      </p>
    ) : null}
  </section>
)

const LocalFeatureSection = ({ speechSummary, onOpenSpeech }: { speechSummary: string; onOpenSpeech: () => void }): ReactElement => (
  <section aria-label="本地功能" className="settings-section">
    <h2 className="settings-section-title">本地功能</h2>
    <div className="settings-list">
      <button type="button" className="settings-list-row" onClick={onOpenSpeech}>
        <span className="settings-row-copy">
          <span className="settings-row-name">本地语音输入</span>
          <span className="settings-row-meta">{speechSummary}</span>
        </span>
        <ChevronRight aria-hidden="true" className="settings-row-chevron" />
      </button>
    </div>
  </section>
)

const LocalStorageDetails = ({ snapshot, busy, onRefresh, onRecover }: { snapshot: LocalSnapshot | null; busy: boolean; onRefresh: () => void; onRecover: () => void }): ReactElement => (
  <details className="settings-details">
    <summary>
      <span>本机存储与恢复</span>
      <ChevronDown aria-hidden="true" className="settings-details-chevron" />
    </summary>
    <div className="settings-details-body">
      <p className="settings-status-line">原始输入、目录授权与模型 Key 保存在当前电脑；真实模型发送须经确认授权。</p>
      <div className="settings-inline-actions">
        <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!getDesktopBridge() || busy} onClick={onRefresh}>
          读取本地工作区
        </Button>
        <Button type="button" variant="ghost" size="sm" className="settings-text-action" disabled={!snapshot || busy} onClick={onRecover}>
          核对磁盘并恢复
        </Button>
      </div>
      {busy ? (
        <p role="status" className="settings-status-line">
          正在核对与保存…
        </p>
      ) : null}
    </div>
  </details>
)

interface LocalResourcesHomeProps {
  snapshot: LocalSnapshot | null
  error: string | null
  busy: boolean
  notice: string
  speechSummary: string
  onOpenProjectFolder: () => void
  onOpenProject: (project: LocalProject) => void
  onOpenSpeech: () => void
  onRefresh: () => void
  onRecover: () => void
}

/** Local projects, speech entry and storage recovery in the shared single-column settings language. */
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
    <LocalStorageDetails snapshot={props.snapshot} busy={props.busy} onRefresh={props.onRefresh} onRecover={props.onRecover} />
  </section>
)
