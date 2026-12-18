import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import type { Catalog } from './skill-settings-types.ts'

/** Authoritative skill catalog with diagnostics; loading bodies stays in the settings container. */
export const SkillCatalogSection = ({ catalog, busy, onRead }: { catalog: Catalog | null; busy: boolean; onRead: (name: string) => void }): ReactElement =>
  catalog ? (
    <div className="flex flex-col gap-3" aria-label="可用 Skills 目录">
      <p role="status" className="text-sm">
        {catalog.complete ? '目录已确认' : '目录不完整，下次发现将重试'} · {catalog.skills.length} 项
      </p>
      {catalog.diagnostics.map((diagnostic, index) => (
        <p key={`${diagnostic.rootId}:${index}`} className="text-destructive text-xs break-all">
          {diagnostic.path} · {diagnostic.message}
        </p>
      ))}
      {catalog.skills.map((skill) => (
        <article key={skill.name} className="flex flex-col gap-2 rounded border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="min-w-0 font-medium wrap-anywhere">{skill.name}</h4>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !skill.available || skill.invocation?.userInvocable === false}
              onClick={(): void => {
                onRead(skill.name)
              }}
            >
              加载正文
            </Button>
          </div>
          <p>{skill.description}</p>
          <p className="text-muted-foreground text-xs break-all">
            {skill.source ? `${skill.source.scope === 'workspace' ? '工作区' : '用户'} · ${skill.source.path}` : '内置'} · {skill.invocation?.modelInvocable === false ? '模型不可调用' : '模型可调用'}{' '}
            · {skill.invocation?.userInvocable === false ? '用户不可调用' : '用户可调用'}
          </p>
        </article>
      ))}
    </div>
  ) : (
    <p role="status">正在发现 Skills…</p>
  )
