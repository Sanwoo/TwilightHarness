/**
 * Module: renderer/workbench/project-settings-parts
 * Responsibility: project permissions and directory grant controls for a local project.
 * Boundary: presentational project sections; mutations go through the project controller.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Ellipsis } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@workspace/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@workspace/ui/components/dropdown-menu'
import { Switch } from '@workspace/ui/components/switch'
import { Textarea } from '@workspace/ui/components/textarea'
import { type LocalProject, type LocalSnapshot } from '@workspace/shared/shell'
import { runLocal, useLocalView } from '../app/local-state.ts'
import { parseNetworkAllowlistText } from '../app/network-allowlist.ts'
import { desktopClient } from '../app/clients/settings.ts'
import type { ProjectCommitContext } from './project-settings-state.ts'

const permissionFields = [['fileAccess', '文件访问']] as const
const clearedNetworkDraftKey = '\u0000cleared'

/** File access permission for a project. */
export const ProjectPermissionSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => (
  <section aria-label="项目权限" className="project-settings-group">
    <h3 className="project-settings-group-title">权限</h3>
    <div className="project-settings-card">
      {permissionFields.map(([permission, label]): ReactElement => (
        <div key={permission} className="project-settings-row">
          <label className="project-settings-row-label" htmlFor={`project-${project.id}-${permission}`}>
            {label}
          </label>
          <Switch
            id={`project-${project.id}-${permission}`}
            aria-label={label}
            checked={project.permissions[permission]}
            disabled={busy}
            onCheckedChange={(checked): void => {
              void runLocal(async (): Promise<LocalSnapshot> => desktopClient.setLocalPermissions({ ...context, permissions: { ...project.permissions, [permission]: checked } }))
            }}
          />
        </div>
      ))}
    </div>
  </section>
)

/** Project-scoped network allowlist; expansions require a native main-process confirmation. */
export const ProjectNetworkAllowlistSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => {
  const savedText = project.networkAllowlist.join('\n')
  const savedKey = `${context.projectId}\u0000${context.generation}\u0000${savedText}`
  const savedKeyRef = useRef(savedKey)
  useLayoutEffect(() => {
    savedKeyRef.current = savedKey
  }, [savedKey])
  const [draft, setDraft] = useState((): { key: string; text: string; error: string } => ({ key: savedKey, text: savedText, error: '' }))
  const text = draft.key === savedKey ? draft.text : savedText
  const error = draft.key === savedKey ? draft.error : ''
  const hintId = `project-${project.id}-network-allowlist-hint`
  const errorId = `project-${project.id}-network-allowlist-error`
  const updateDraft = (change: { text?: string; error?: string }): void =>
    setDraft((state) => ({
      key: savedKey,
      text: state.key === savedKey ? state.text : savedText,
      error: state.key === savedKey ? state.error : '',
      ...change,
    }))
  const save = (): void => {
    if (busy) return
    const startKey = savedKey
    const startText = text
    const parsed = parseNetworkAllowlistText(text)
    if (parsed.error) {
      updateDraft({ error: parsed.error })
      return
    }
    updateDraft({ error: '' })
    void runLocal(async (): Promise<LocalSnapshot> => desktopClient.setProjectNetworkAllowlist({ ...context, allowlist: parsed.allowlist })).then((saved): void => {
      if (!saved) {
        const message = useLocalView.getState().error ?? '网络白名单未保存，请刷新后重试。'
        useLocalView.setState({ error: null })
        if (savedKeyRef.current === startKey) setDraft({ key: startKey, text: startText, error: message })
        toast.error(message, { id: 'project-network-allowlist' })
        return
      }
      if (savedKeyRef.current === startKey) setDraft({ key: clearedNetworkDraftKey, text: '', error: '' })
      toast.success('网络白名单已保存。', { id: 'project-network-allowlist' })
    })
  }
  return (
    <section aria-label="项目网络白名单" className="project-settings-group">
      <h3 className="project-settings-group-title">网络白名单</h3>
      <div className="project-settings-card project-settings-network">
        <p className="project-settings-network-hint">受限模式默认断网；白名单仅允许列出的域名。配置由本机 main 保存，项目内文件不能修改；扩权保存需原生确认。</p>
        <label className="project-settings-row-label" htmlFor={`project-${project.id}-network-allowlist`}>
          网络白名单
        </label>
        <Textarea
          id={`project-${project.id}-network-allowlist`}
          rows={4}
          value={text}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          placeholder="每行一个域名，支持 *.example.com 和 host:port"
          onChange={(event): void => updateDraft({ text: event.target.value, error: '' })}
        />
        <p id={hintId} className="project-settings-network-hint">
          每行一个域名，支持 *.example.com 和 host:port（也可用逗号分隔）；留空表示拒绝全部网络。
        </p>
        {error ? (
          <p id={errorId} role="alert" className="project-settings-error">
            {error}
          </p>
        ) : null}
        <div className="project-settings-network-actions">
          <Button type="button" size="sm" disabled={busy} aria-busy={busy} onClick={save}>
            {busy ? '保存中…' : '保存网络白名单'}
          </Button>
        </div>
      </div>
    </section>
  )
}

/** Directory authorization action plus authorized grants with revocation actions. */
export const ProjectGrantSection = ({ project, busy, context }: { project: LocalProject; busy: boolean; context: ProjectCommitContext }): ReactElement => {
  const addDirectoryRef = useRef<HTMLButtonElement>(null)
  const revokeFocusId = useRef<string | null>(null)
  useEffect(() => {
    const grantId = revokeFocusId.current
    if (!grantId || busy) return
    const grant = project.grants.find((row) => row.id === grantId)
    if (grant?.active) return
    revokeFocusId.current = null
    addDirectoryRef.current?.focus()
  }, [busy, project.grants])
  return (
    <section aria-label="目录授权" className="project-settings-group">
      <div className="project-settings-group-header">
        <h3 className="project-settings-group-title">目录授权</h3>
        <Button
          ref={addDirectoryRef}
          type="button"
          variant="ghost"
          size="sm"
          className="project-settings-link-action"
          disabled={busy}
          onClick={(): void => {
            void runLocal(async (): Promise<LocalSnapshot> => desktopClient.chooseDirectory(context))
          }}
        >
          {project.folder ? '添加目录' : '选择项目文件夹'}
        </Button>
      </div>
      {project.grants.length ? (
        <div className="project-settings-card">
          {project.grants.map((grant): ReactElement => (
            <div key={grant.id} className={grant.active ? 'project-settings-row' : 'project-settings-row is-muted'}>
              <span className="project-settings-row-label">{grant.name}</span>
              <span className="project-settings-row-trailing">
                <span className="project-settings-row-status">{grant.active ? '已授权' : '已撤销'}</span>
                {grant.active ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="ghost" size="icon-xs" className="project-settings-menu-trigger" aria-label={`${grant.name} 操作`}>
                        <Ellipsis aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" sideOffset={6} className="project-settings-menu">
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={busy || !grant.active}
                        onSelect={(): void => {
                          revokeFocusId.current = grant.id
                          void runLocal(async (): Promise<LocalSnapshot> => desktopClient.revokeDirectory({ ...context, grantId: grant.id })).then((saved): void => {
                            if (!saved && revokeFocusId.current === grant.id) revokeFocusId.current = null
                          })
                        }}
                      >
                        撤销授权
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="project-settings-card">
          <p className="project-settings-empty">尚未添加授权目录。</p>
        </div>
      )}
    </section>
  )
}

/** Irreversible project deletion entry; the native confirmation and durable cleanup stay in main. */
export const ProjectDangerSection = ({ busy, onRemove }: { busy: boolean; onRemove: () => void }): ReactElement => (
  <div className="project-settings-danger">
    <Button type="button" variant="destructive" size="sm" disabled={busy} aria-busy={busy} onClick={onRemove}>
      删除项目
    </Button>
  </div>
)
