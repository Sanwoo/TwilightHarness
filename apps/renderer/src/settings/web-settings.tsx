import type { LocalScopeInput, WebSearchConfig } from '@workspace/shared'
import { defaultWebSearchConfig, webDefaults } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { type ReactElement } from 'react'
import { localQueries, localQueryKey, useLocalQuery } from '../app/query-client.ts'
import { useMergeState } from '../hooks/use-merge-state.ts'
import { usePageVisible } from '../hooks/use-page-visible.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

const webDrafts = createSessionDraft<{ config: WebSearchConfig; key: string; memory: boolean; revision: number }>()

export const WebSettingsPanel = (scope: LocalScopeInput): ReactElement => <WebSettingsForm key={JSON.stringify([scope.scopeId, scope.generation])} {...scope} />

const WebSettingsForm = ({ scopeId, generation }: LocalScopeInput): ReactElement => {
  const visible = usePageVisible()
  const queryKey = localQueryKey('web-settings', { scopeId, generation })
  const reading = useLocalQuery({ queryKey, enabled: visible, read: () => window.harness!.getWebSettings({ scopeId, generation }) })
  const saved = reading.data ?? null
  const draft = webDrafts.useDraft({ scopeId, generation }, 'search', {
    config: saved?.config ?? defaultWebSearchConfig(),
    key: '',
    memory: saved?.persistence === 'memory' || !saved?.protectedStorage,
    revision: saved?.revision ?? 0,
  })
  const { config, key, memory } = draft.value
  const setConfig = (config: WebSearchConfig): void => draft.change({ config })
  const setKey = (key: string): void => draft.change({ key })
  const setMemory = (memory: boolean): void => draft.change({ memory })
  const conflict = draft.edited && !!saved && draft.value.revision !== saved.revision
  const [{ busy, message, error }, update] = useMergeState(() => ({ busy: false, message: '', error: '' }))
  const save = async (clearKey = false): Promise<void> => {
    if (!saved) return
    update({ busy: true, error: '', message: '' })
    try {
      const result = await window.harness!.saveWebSettings({
        scopeId,
        generation,
        expectedRevision: clearKey ? saved.revision : draft.value.revision,
        config: clearKey ? saved.config : config,
        ...(clearKey ? { clearKey: true } : key ? { key } : {}),
        persistence: memory ? 'memory' : 'protected',
      })
      if (localQueries.getQueryCache().find({ queryKey, exact: true })) localQueries.setQueryData(queryKey, result)
      if (!clearKey) draft.reset(draft.value)
      update({ message: clearKey ? '搜索凭据已撤销。' : '网页检索配置已保存。' })
    } catch (error: unknown) {
      update({ error: ipcErrorMessage(error, '配置未保存，请重试。') })
    } finally {
      update({ busy: false })
    }
  }
  return (
    <section aria-label="网页检索设置" className="settings-section">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-medium">网页检索</h2>
        <Badge variant={saved?.ready ? 'secondary' : 'outline'}>{saved?.ready ? '搜索已配置' : '搜索不可用'}</Badge>
      </div>
      <p className="text-muted-foreground text-sm">DeepSeek Messages 搜索 · HTTP(S) 匿名抓取</p>
      {saved?.reason ? (
        <p role="status" className="text-muted-foreground text-sm">
          {saved.reason} 当前模型请求不会提供搜索工具。
        </p>
      ) : null}
      <form
        onSubmit={(event): void => {
          event.preventDefault()
          void save()
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="web-endpoint">搜索 Messages API Base URL</FieldLabel>
            <Input id="web-endpoint" value={config.baseURL} required maxLength={2048} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, baseURL: event.target.value })} />
            <FieldDescription>仅向此地址发送搜索凭据；不会使用聊天模型的端点或 Key。修改地址或引用后，需重新填写 Key。</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="web-key-ref">API Key 引用</FieldLabel>
            <Input
              id="web-key-ref"
              value={config.credentialRef}
              required
              pattern="[A-Za-z][A-Za-z0-9_]{0,79}"
              disabled={busy || !saved}
              onChange={(event) => setConfig({ ...config, credentialRef: event.target.value })}
            />
            <FieldDescription>此 Profile 内独立保存的凭据名称，不自动读取同名环境变量。</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="web-key">搜索 API Key</FieldLabel>
            <Input
              id="web-key"
              type="password"
              autoComplete="off"
              maxLength={4096}
              value={key}
              disabled={busy || !saved}
              placeholder={saved?.hasKey ? '已保存；留空保留同一端点的凭据' : '填写搜索专用 Key'}
              onChange={(event) => setKey(event.target.value)}
            />
            <FieldDescription>{saved?.persistence === 'memory' ? '现有凭据仅本次会话有效。' : saved?.hasKey ? '现有凭据已由系统安全存储保护。' : '未保存搜索凭据。'}</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="web-memory" checked={memory} disabled={busy || !saved?.protectedStorage} onCheckedChange={(checked) => setMemory(checked === true)} />
            <FieldLabel htmlFor="web-memory">新 Key 仅本次会话使用</FieldLabel>
          </Field>
          <Field>
            <FieldLabel htmlFor="web-model">搜索辅助模型</FieldLabel>
            <Input id="web-model" value={config.model} required maxLength={160} disabled={busy || !saved} onChange={(event) => setConfig({ ...config, model: event.target.value })} />
          </Field>
          <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/settings-panel:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="web-tokens">最大输出 Token</FieldLabel>
              <Input
                id="web-tokens"
                type="number"
                min={1}
                max={65536}
                required
                value={config.maxTokens}
                disabled={busy || !saved}
                onChange={(event) => setConfig({ ...config, maxTokens: Number(event.target.value) })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="web-uses">单次最多搜索次数</FieldLabel>
              <Input
                id="web-uses"
                type="number"
                min={1}
                max={20}
                required
                value={config.maxUses}
                disabled={busy || !saved}
                onChange={(event) => setConfig({ ...config, maxUses: Number(event.target.value) })}
              />
            </Field>
          </FieldGroup>
          <p className="text-muted-foreground text-xs">
            每次调用最多 {webDefaults.maxQueries} 个查询、{webDefaults.maxResults} 条来源，限时 30 秒。每个查询消耗一次独立模型请求；辅助正文不作为检索来源。HTTP 抓取无需 Key，正文上限 5 MB / 100,000
            字符，仅跟随同源重定向。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !saved || conflict}>
              {busy ? '正在保存…' : '保存搜索配置'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !saved?.hasKey}
              onClick={(): void => {
                void save(true)
              }}
            >
              撤销搜索凭据
            </Button>
          </div>
        </FieldGroup>
      </form>
      {conflict ? <DraftConflict disabled={busy} reload={() => draft.reset()} rebase={() => draft.change({ revision: saved!.revision })} /> : null}
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
      {error || reading.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {error || '网页检索配置读取失败。'}
            <Button
              variant="outline"
              disabled={reading.isFetching || busy}
              onClick={() => {
                void reading.refetch()
              }}
            >
              {reading.isFetching ? '正在读取…' : '重新读取'}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </section>
  )
}
