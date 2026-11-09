import { useEffect, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Checkbox } from '@workspace/ui/components/checkbox'
import type { SkillSettings, SkillRoot, SkillBridge } from '@workspace/contracts'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useLocalView } from '../app/local-state.ts'
import { SkillCard } from '../skills/skill-results.tsx'

type Catalog = Awaited<ReturnType<SkillBridge['getSkillCatalog']>>
type Loaded = Awaited<ReturnType<SkillBridge['readSkill']>>

export const SkillSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const [settings, setSettings] = useState<SkillSettings | null>(null)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [projectId, setProjectId] = useState('')
  const [path, setPath] = useState('')
  const [scope, setScope] = useState<'user' | 'workspace'>('user')
  const [editing, setEditing] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [file, setFile] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const scopeId = local?.scopeId
  const generation = local?.generation
  useEffect((): (() => void) | undefined => {
    if (!scopeId || !generation || !window.harness) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      void Promise.all([bridge.readSetting('skills'), window.harness!.getSkillCatalog({ scopeId, generation, ...(projectId ? { projectId } : {}) })])
        .then(([value, catalog]) => {
          if (active) {
            setSettings(value)
            setCatalog(catalog)
            setError('')
          }
        })
        .catch((): void => {
          if (active) setError('Skills 读取失败，请刷新重试。')
        })
    }
    refresh()
    const unsubscribe = window.harness.onSkillsChanged((): void => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
    })
    return (): void => {
      active = false
      clearTimeout(timer)
      unsubscribe()
    }
  }, [bridge, scopeId, generation, projectId])
  const refresh = async (): Promise<void> => {
    if (!local) return
    setBusy(true)
    setError('')
    try {
      setSettings(await bridge.readSetting('skills'))
      setCatalog(await window.harness!.getSkillCatalog({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), refresh: true }))
    } catch {
      setError('Skills 刷新失败，请检查根设置后重试。')
    } finally {
      setBusy(false)
    }
  }
  const save = async (roots: SkillRoot[]): Promise<void> => {
    if (!settings) return
    setBusy(true)
    setError('')
    try {
      setSettings(await bridge.writeSetting('skills', settings.revision, roots))
      setPath('')
      setEditing(null)
      setLoaded(null)
    } catch {
      setError('根设置未保存，请刷新后重试。路径必须为绝对路径，工作区须已选择。')
    } finally {
      setBusy(false)
    }
  }
  const read = async (name: string, file?: string): Promise<void> => {
    if (!local) return
    setBusy(true)
    setError('')
    try {
      setLoaded(await window.harness!.readSkill({ scopeId: local.scopeId, generation: local.generation, ...(projectId ? { projectId } : {}), name, ...(file ? { file } : {}) }))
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
          disabled={!settings || busy}
          onClick={(): void => {
            void refresh()
          }}
        >
          刷新 Skills
        </Button>
      </div>
      <label className="flex flex-col gap-2 text-sm">
        <span>查看工作区</span>
        <select
          aria-label="Skills 工作区"
          value={projectId}
          disabled={busy}
          onChange={(event): void => {
            setProjectId(event.target.value)
            setLoaded(null)
          }}
          className="w-full rounded border bg-transparent p-2"
        >
          <option value="">仅用户级与内置 Skills</option>
          {local?.projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>
      <p className="text-muted-foreground text-xs">根目录仅授权 Skill 文本读取。工作区根优先于内置 Skills，用户根随后；同级按根顺序和文件名选择同名项。内容不授予执行或安装权限。</p>
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          const root: SkillRoot = {
            id: editing ?? crypto.randomUUID(),
            path,
            scope,
            ...(scope === 'workspace' ? { projectId } : {}),
            enabled: settings?.roots.find((root) => root.id === editing)?.enabled ?? true,
          }
          void save(editing ? settings!.roots.map((entry) => (entry.id === editing ? root : entry)) : [...settings!.roots, root])
        }}
      >
        <FieldGroup className="flex-row flex-wrap items-end gap-2">
          <Field className="min-w-48 flex-1">
            <FieldLabel htmlFor="skill-root-path">Skill 根绝对路径</FieldLabel>
            <Input id="skill-root-path" value={path} required maxLength={4096} onChange={(event): void => setPath(event.target.value)} placeholder="/path/to/skills" />
          </Field>
          <Field className="w-auto">
            <FieldLabel htmlFor="skill-root-scope" className="sr-only">
              Skill 根级别
            </FieldLabel>
            <select
              id="skill-root-scope"
              aria-label="Skill 根级别"
              value={scope}
              disabled={busy}
              onChange={(event): void => setScope(event.target.value as 'user' | 'workspace')}
              className="rounded border bg-transparent p-2 text-sm"
            >
              <option value="user">用户级</option>
              <option value="workspace">当前工作区</option>
            </select>
          </Field>
          <Button disabled={!settings || busy || !path.trim() || (scope === 'workspace' && !projectId) || (!editing && settings.roots.length >= 32)}>{editing ? '保存根路径' : '添加 Skill 根'}</Button>
          {editing ? (
            <Button
              type="button"
              variant="ghost"
              onClick={(): void => {
                setEditing(null)
                setPath('')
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
                setEditing(root.id)
                setPath(root.path)
                setScope(root.scope)
                if (root.projectId) setProjectId(root.projectId)
              }}
            >
              编辑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                void save(settings.roots.filter((entry) => entry.id !== root.id))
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
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-medium">{skill.name}</h4>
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
              disabled={busy}
              onClick={(): void => {
                void read(loaded.summary.name, reference)
              }}
            >
              {reference}
            </Button>
          ))}
          <form
            className="flex gap-2"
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
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </section>
  )
}
