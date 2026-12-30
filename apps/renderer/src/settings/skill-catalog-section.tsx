import type { ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import type { Catalog } from './skill-settings-types.ts'
import { SettingsTextButton } from './settings-feedback.tsx'

/** Authoritative skill catalog with diagnostics; loading bodies stays in the settings container. */
export const SkillCatalogSection = ({ catalog, busy, onRead }: { catalog: Catalog | null; busy: boolean; onRead: (name: string) => void }): ReactElement =>
  catalog ? (
    <div className="settings-fields" aria-label="可用 Skills 目录">
      <p role="status" className="settings-status-line" style={{ marginTop: 0 }}>
        {catalog.complete ? '目录已确认' : '目录不完整，下次发现将重试'} · {catalog.skills.length} 项
      </p>
      {catalog.diagnostics.map((diagnostic, index) => (
        <p key={`${diagnostic.rootId}:${index}`} role="alert" className="settings-status-line is-error break-all">
          {diagnostic.path} · {diagnostic.message}
        </p>
      ))}
      {catalog.skills.map((skill) => (
        <div key={skill.name} className="settings-item-row">
          <span className="settings-item-copy">
            <span className="settings-row-name wrap-anywhere">{skill.name}</span>
            <span className="settings-item-desc">{skill.description}</span>
            <span className="settings-row-meta break-all">
              {skill.source ? `${skill.source.scope === 'workspace' ? '工作区' : '用户'} · ${skill.source.path}` : '内置'} ·{' '}
              {skill.invocation?.modelInvocable === false ? '模型不可调用' : '模型可调用'} · {skill.invocation?.userInvocable === false ? '用户不可调用' : '用户可调用'}
            </span>
          </span>
          <span className="settings-row-actions">
            <SettingsTextButton
              disabled={busy || !skill.available || skill.invocation?.userInvocable === false}
              onClick={(): void => {
                onRead(skill.name)
              }}
            >
              加载正文
            </SettingsTextButton>
          </span>
        </div>
      ))}
    </div>
  ) : (
    <div role="status" aria-label="正在发现 Skills…" aria-busy="true" className="settings-fields">
      <Skeleton className="h-4 w-48" aria-hidden="true" />
      {[0, 1].map((index) => (
        <div key={index} className="settings-item-row settings-row-skeleton" aria-hidden="true">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-2/3" />
          </div>
          <Skeleton className="settings-skeleton-action" />
        </div>
      ))}
    </div>
  )
