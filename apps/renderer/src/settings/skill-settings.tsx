import { createSessionDraft } from '../app/session-draft.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Checkbox } from '@workspace/ui/components/checkbox'
import type { SkillSettings, SkillRoot, SkillBridge } from '@workspace/shared'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useLocalView } from '../app/local-state.ts'
import { SkillCard } from '../plugins/skill-results.tsx'

const skillSelection = createSessionDraft<{ projectId: string; editing: string | null; file: string }>()
const skillDrafts = createSessionDraft<{ path: string; scope: 'user' | 'workspace'; projectId: string; revision: number }>()

type Catalog = Awaited<ReturnType<SkillBridge['getSkillCatalog']>>
type Loaded = Awaited<ReturnType<SkillBridge['readSkill']>>

export const SkillSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const [settings, setSettings] = useState<SkillSettings | null>(null)
  const [savedCatalog, setCatalog] = useState<Catalog | null>(null)
  const selection = skillSelection.useDraft(local, 'selection', { projectId: '', editing: null, file: '' })
  const { editing, file } = selection.value
  const root = settings?.roots.find((entry) => entry.id === editing)
  const draft = skillDrafts.useDraft(local, JSON.stringify(editing), {
    path: root?.path ?? '',
    scope: root?.scope ?? 'user',
    projectId: root?.projectId ?? selection.value.projectId,
    revision: settings?.revision ?? 0,
  })
  const { path, scope } = draft.value
  const projectId = scope === 'workspace' ? draft.value.projectId : selection.value.projectId
  const conflict = draft.edited && !!settings && draft.value.revision !== settings.revision
  const setProjectId = (projectId: string): void => {
    selection.change({ projectId })
    if (scope === 'workspace') draft.change({ projectId })
  }
  const setPath = (path: string): void => draft.change({ path })
  const setScope = (scope: 'user' | 'workspace'): void => draft.change({ scope, projectId: selection.value.projectId })
  const setFile = (file: string): void => selection.change({ file })
  const [loadedFile, setLoadedFile] = useState<{ key: string; file: Loaded } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const scopeId = local?.scopeId
  const generation = local?.generation
  const sequence = useRef({ value: 0 })
  const catalogKey = JSON.stringify([scopeId, generation, projectId])
  const loaded = loadedFile?.key === catalogKey ? loadedFile.file : null
  const readError = failure?.key === catalogKey ? failure.message : ''
  const [loadedKey, setLoadedKey] = useState('')
  const catalog = loadedKey === catalogKey ? savedCatalog : null
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !window.harness) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const reads = sequence.current
    const refresh = (): void => {
      const request = ++reads.value
      void Promise.all([bridge.readSetting('skills'), window.harness!.getSkillCatalog({ scopeId, generation, ...(projectId ? { projectId } : {}) })])
        .then(([value, catalog]) => {
          if (active && reads.value === request) {
            setLoadedKey(catalogKey)
            setSettings(value)
            setCatalog(catalog)
            setFailure(null)
          }
        })
        .catch((): void => {
          if (active && reads.value === request) setFailure({ key: catalogKey, message: 'Skills 读取失败，请刷新重试。' })
        })
    }
    refresh()
    const unsubscribe = window.harness.onSkillsChanged((): void => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
    })
    return (): void => {
      active = false
      reads.value++
      clearTimeout(timer)
      unsubscribe()
    }
  }, [bridge, scopeId, generation, projectId, catalogKey])
  const refresh = async (): Promise<void> => {
    if (!local) return
    setBusy(true)
    setFailure(null)
    const request = ++sequence.current.value
    try {
      const [value, next] = await Promise.all([
        bridge.readSetting('skills'),
        window.harness!.getSkillCatalog({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), refresh: true }),
      ])
      if (sequence.current.value !== request) return
      setLoadedKey(catalogKey)
      setSettings(value)
      setCatalog(next)
    } catch {
      if (sequence.current.value === request) setFailure({ key: catalogKey, message: 'Skills 刷新失败，请检查根设置后重试。' })
    } finally {
      setBusy(false)
    }
  }
  const save = async (roots: SkillRoot[], revision = settings?.revision): Promise<boolean> => {
    if (revision === undefined) return false
    setBusy(true)
    setError('')
    try {
      setSettings(await bridge.writeSetting('skills', revision, roots))
      return true
    } catch {
      setError('根设置未保存，请刷新后重试。路径必须为绝对路径，工作区须已选择。')
      return false
    } finally {
      setBusy(false)
    }
  }
  const read = async (name: string, file?: string): Promise<void> => {
    if (!local) return
    setBusy(true)
    setError('')
    try {
      setLoadedFile({
        key: catalogKey,
        file: await window.harness!.readSkill({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), name, ...(file ? { file } : {}) }),
      })
      setFile('')
    } catch {
      setError('Skill 已变化、不可用或引用超出授权范围，请刷新目录。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Skills 设置" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">Skills</h3>
        <Button
          variant="outline"
          disabled={!local || busy}
          onClick={(): void => {
            void refresh()
          }}
        >
          刷新 Skills
        </Button>
      </div>
      <Field>
        <FieldLabel htmlFor="skills-workspace">查看工作区</FieldLabel>
        <Select
          value={projectId || 'user'}
          disabled={busy}
          onValueChange={(value): void => {
            setProjectId(value === 'user' ? '' : value)
            setLoadedFile(null)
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
      <p className="text-muted-foreground text-xs">根目录仅授权 Skill 文本读取。工作区根优先于内置 Skills，用户根随后；同级按根顺序和文件名选择同名项。内容不授予执行或安装权限。</p>
      {conflict ? <DraftConflict disabled={busy} reload={() => draft.reset()} rebase={() => draft.change({ revision: settings!.revision })} /> : null}
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          if (!settings || conflict) return
          const root: SkillRoot = {
            id: editing ?? crypto.randomUUID(),
            path,
            scope,
            ...(scope === 'workspace' ? { projectId } : {}),
            enabled: settings?.roots.find((root) => root.id === editing)?.enabled ?? true,
          }
          void save(editing ? settings.roots.map((entry) => (entry.id === editing ? root : entry)) : [...settings.roots, root], draft.value.revision).then((accepted) => {
            if (!accepted) return
            draft.reset(draft.value)
            selection.change({ editing: null })
            setLoadedFile(null)
          })
        }}
      >
        <FieldGroup className="settings-inline-form">
          <Field>
            <FieldLabel htmlFor="skill-root-path">Skill 根绝对路径</FieldLabel>
            <Input id="skill-root-path" value={path} required maxLength={4096} disabled={busy || !settings} onChange={(event): void => setPath(event.target.value)} placeholder="/path/to/skills" />
          </Field>
          <Field className="w-auto">
            <FieldLabel htmlFor="skill-root-scope" className="sr-only">
              Skill 根级别
            </FieldLabel>
            <Select value={scope} disabled={busy} onValueChange={(value): void => setScope(value as 'user' | 'workspace')}>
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
          <Button disabled={!settings || busy || conflict || !path.trim() || (scope === 'workspace' && !projectId) || (!editing && settings.roots.length >= 32)}>
            {editing ? '保存根路径' : '添加 Skill 根'}
          </Button>
          {editing ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={(): void => {
                draft.reset()
                selection.change({ editing: null })
              }}
            >
              取消编辑
            </Button>
          ) : null}
        </FieldGroup>
      </form>
      <ul className="flex flex-col gap-2">
        {settings?.roots.map((root) => (
          <li key={root.id} className="flex flex-wrap items-center gap-2 rounded border p-3 text-sm">
            <label className="flex min-w-0 flex-1 items-start gap-2">
              <Checkbox
                aria-label={`启用 ${root.path}`}
                checked={root.enabled}
                disabled={busy}
                onCheckedChange={(checked): void => {
                  void save(settings.roots.map((entry) => (entry.id === root.id ? { ...entry, enabled: checked === true } : entry)))
                }}
              />
              <span className="break-all">
                {root.path}
                <span className="text-muted-foreground block text-xs">
                  {root.scope === 'user' ? '用户级' : (local?.projects.find((project) => project.id === root.projectId)?.name ?? '工作区不可用')}
                </span>
              </span>
            </label>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                selection.change({ editing: root.id, projectId: root.projectId ?? selection.value.projectId })
              }}
            >
              编辑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                void save(settings.roots.filter((entry) => entry.id !== root.id)).then((accepted) => {
                  if (!accepted || editing !== root.id) return
                  draft.reset(draft.value)
                  selection.change({ editing: null })
                })
              }}
            >
              移除
            </Button>
          </li>
        ))}
      </ul>
      {catalog ? (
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
                    void read(skill.name)
                  }}
                >
                  加载正文
                </Button>
              </div>
              <p>{skill.description}</p>
              <p className="text-muted-foreground text-xs break-all">
                {skill.source ? `${skill.source.scope === 'workspace' ? '工作区' : '用户'} · ${skill.source.path}` : '内置'} ·{' '}
                {skill.invocation?.modelInvocable === false ? '模型不可调用' : '模型可调用'} · {skill.invocation?.userInvocable === false ? '用户不可调用' : '用户可调用'}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <p role="status">正在发现 Skills…</p>
      )}
      {loaded ? (
        <div className="flex flex-col gap-3" aria-label="Skill 正文预览">
          <SkillCard value={loaded} />
          {loaded.references.map((reference) => (
            <Button
              key={reference}
              variant="outline"
              size="sm"
              className="h-auto max-w-full justify-start self-start py-2 text-left wrap-anywhere whitespace-normal"
              disabled={busy}
              onClick={(): void => {
                void read(loaded.summary.name, reference)
              }}
            >
              {reference}
            </Button>
          ))}
          <form
            className="settings-inline-form"
            onSubmit={(event): void => {
              event.preventDefault()
              void read(loaded.summary.name, file)
            }}
          >
            <Input aria-label="Skill 相对引用" value={file} onChange={(event): void => setFile(event.target.value)} placeholder="references/example.md" />
            <Button disabled={busy || !file.trim()}>读取引用</Button>
          </form>
        </div>
      ) : null}
      {error || readError ? (
        <p role="alert" className="text-destructive text-sm">
          {error || readError}
        </p>
      ) : null}
    </section>
  )
}
