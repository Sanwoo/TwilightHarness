import { QueryObserver } from '@tanstack/react-query'
import { forgeReferenceUrl, type ForgeAction, type ForgeDiff, type ForgeFile, type ForgeMethod, type ForgeScope, type ForgeText, type ForgeView } from '@workspace/shared/capabilities'
import { type ResourceScope } from '@workspace/shared/resources'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { cancelInactiveLocalQuery, localQueries, localQueryKey, readLocalQuery, refreshLocalQuery } from '../../app/query-client.ts'
import { useMergeState } from '../../hooks/use-merge-state.ts'
import { useResourceAccess } from './resource-catalog.ts'
import { useDialogReturnFocus } from '../../hooks/use-dialog-return-focus.ts'

const methodNames: Record<ForgeMethod, string> = { squash: 'Squash', merge: 'Merge commit', rebase: 'Rebase' }
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : 'Forge 请求未完成，请刷新。')

/** A static resource slot owns its subscription only while visible; no model request is used for polling. */
export const ForgePanel = ({ scope, visible }: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const access = useResourceAccess(scope.projectId)
  return <ForgePanelView key={JSON.stringify([scope.scopeId, scope.generation, scope.projectId, scope.conversationId, access])} scope={scope} visible={visible} access={access} />
}

/** Retire retained PR content and pending actions together when their authority changes. */
const ForgePanelView = ({ scope, visible, access }: { scope: ResourceScope; visible: boolean; access: string }): ReactElement => {
  const target = useMemo(
    (): ForgeScope => ({ scopeId: scope.scopeId, generation: scope.generation, projectId: scope.projectId, conversationId: scope.conversationId }),
    [scope.scopeId, scope.generation, scope.projectId, scope.conversationId],
  )
  const [view, setView] = useState<ForgeView | null>(null)
  const [readError, setReadError] = useState('')
  const [reference, setReference] = useState('')
  const [{ error, busy }, update] = useMergeState(() => ({ error: '', busy: false }))
  const lastBinding = useRef<string | null>(null)
  const publishView = useCallback(
    (next: ForgeView): void => {
      const binding = next.binding?.id ?? null
      if (lastBinding.current !== binding) update({ error: '' })
      lastBinding.current = binding
      setView(next)
    },
    [update],
  )
  const [confirm, setConfirm] = useState<ForgeAction | null>(null)
  const [method, setMethod] = useState<ForgeMethod>('squash')
  const [diff, setDiff] = useState<{ key: string; value: ForgeDiff } | null>(null)
  const [selected, setSelected] = useState('')
  const [fileText, setFileText] = useState<{ key: string; label: string; value: ForgeText } | null>(null)
  const [fileRead, setFileRead] = useState<{ key: string; busy: boolean; error: string }>({ key: '', busy: false, error: '' })
  const fileRequest = useRef<object | null>(null)
  const focus = useDialogReturnFocus()
  const binding = view?.binding
  const snapshot = view?.snapshot
  const key = JSON.stringify([binding?.id, snapshot?.headSha, snapshot?.baseSha])
  const currentDiff = diff?.key === key ? diff.value : null
  const file = currentDiff?.files.find((row) => row.path === selected) ?? currentDiff?.files[0]
  const fileKey = JSON.stringify([target, key, file?.path])
  useLayoutEffect(() => {
    fileRequest.current = null
    return (): void => {
      fileRequest.current = null
    }
  }, [fileKey])
  const readFile = async (side: 'head' | 'base'): Promise<void> => {
    if (!file || !binding || !snapshot) return
    const request = {}
    fileRequest.current = request
    const commit = side === 'head' ? snapshot.headSha : snapshot.baseSha
    const identity = JSON.stringify([fileKey, side, commit])
    setFileRead({ key: fileKey, busy: true, error: '' })
    setFileText(null)
    try {
      const value = await window.harness!.readForgeFile({ ...target, bindingId: binding.id, headSha: snapshot.headSha, path: file.path, side, commit })
      if (fileRequest.current === request) setFileText({ key: identity, label: `${side === 'head' ? file.path : (file.previousPath ?? file.path)} @ ${commit}`, value })
    } catch (error: unknown) {
      if (fileRequest.current === request) setFileRead({ key: fileKey, busy: false, error: errorMessage(error) })
    } finally {
      if (fileRequest.current === request) {
        fileRequest.current = null
        setFileRead((saved) => ({ ...saved, busy: false }))
      }
    }
  }
  useEffect(() => {
    if (!visible) return
    const watchId = crypto.randomUUID()
    const queryKey = localQueryKey('forge', target, target.projectId, target.conversationId, access, watchId)
    const observer = new QueryObserver(localQueries, {
      queryKey,
      queryFn: ({ signal }): Promise<ForgeView> => readLocalQuery(signal, () => window.harness!.watchForge({ ...target, watchId, active: true })),
      // Fetch/stale notices must not republish cached data over an explicit operation's result.
      notifyOnChangeProps: ['data', 'error', 'dataUpdatedAt', 'errorUpdatedAt'],
    })
    const unobserve = observer.subscribe((result): void => {
      if (result.isSuccess) {
        publishView(result.data)
        setReadError('')
      } else if (result.isError) {
        setView(null)
        setReadError(errorMessage(result.error))
      }
    })
    const read = (): void => refreshLocalQuery(observer.getCurrentQuery())
    const unsubscribe = window.harness!.onForgeChanged(read)
    const heartbeat = setInterval(read, 10000)
    return () => {
      clearInterval(heartbeat)
      unsubscribe()
      unobserve()
      observer.destroy()
      cancelInactiveLocalQuery(queryKey)
      void window.harness!.watchForge({ ...target, watchId, active: false }).catch(() => {})
    }
  }, [target, visible, access, publishView])
  const run = (action: () => Promise<void>): void => {
    const binding = lastBinding.current
    update({ busy: true, error: '' })
    void action()
      .catch((error: unknown) => {
        if (binding === lastBinding.current) update({ error: errorMessage(error) })
      })
      .finally(() => update({ busy: false }))
  }
  const bind = (value: string | null): void =>
    run(async () => {
      publishView(await window.harness!.bindForge({ ...target, expectedBindingId: binding?.id ?? null, reference: value }))
      setReference('')
    })
  const requestAction = (action: 'ready' | 'merge'): void => {
    if (!binding?.ref || !snapshot) return
    setConfirm({
      ...target,
      bindingId: binding.id,
      requestId: crypto.randomUUID(),
      action,
      headSha: snapshot.headSha,
      ...(action === 'merge' ? { method: snapshot.methods.includes(method) ? method : snapshot.methods[0] } : {}),
      confirm: 'execute-once',
    })
  }
  return (
    <section aria-label="GitHub PR" className="flex min-w-0 flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">GitHub PR</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !view || view.refreshing}
          onClick={() =>
            run(async () => {
              publishView(await window.harness!.refreshForge(target))
            })
          }
        >
          刷新 PR
        </Button>
      </div>
      <p className="text-muted-foreground text-xs break-all">
        {view?.repository ? `${view.repository.host}/${view.repository.owner}/${view.repository.name} · ${view.branch ?? 'detached HEAD'}` : '读取当前会话 Git 目录'}
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          bind(reference)
        }}
      >
        <FieldGroup className="min-w-0 flex-[1_1_240px]">
          <Field>
            <FieldLabel htmlFor={`forge-ref-${scope.conversationId}`}>PR URL 或编号</FieldLabel>
            <Input
              id={`forge-ref-${scope.conversationId}`}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="https://github.com/owner/repo/pull/123"
              maxLength={4096}
              disabled={busy}
            />
          </Field>
        </FieldGroup>
        <Button type="submit" size="sm" disabled={busy || !reference.trim() || !view}>
          绑定 PR
        </Button>
        {binding?.ref ? (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => bind(null)}>
            解绑
          </Button>
        ) : null}
      </form>
      {view?.candidates.length && !binding?.ref ? (
        <div className="flex flex-wrap gap-2">
          {view.candidates.map((ref) => (
            <Button key={ref.number} size="sm" variant="outline" disabled={busy} onClick={() => bind(forgeReferenceUrl(ref))}>
              绑定 #{ref.number}
            </Button>
          ))}
        </div>
      ) : null}
      {binding?.ref ? <p className="break-all">已绑定 {forgeReferenceUrl(binding.ref)}</p> : <p>此 Session 尚未绑定 PR。</p>}
      {view?.updatedAt ? <p className="text-muted-foreground text-xs">最近观察 {new Date(view.updatedAt).toLocaleString()}</p> : null}
      {view?.refreshing || busy ? <p role="status">正在读取或执行…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {readError ? <p role="alert">{readError}</p> : null}
      {view?.error ? (
        <p role="alert">
          {view.error.message}（{view.error.code}）
        </p>
      ) : null}
      {view?.action ? (
        <div role="status" className="rounded-md border p-3">
          <p>
            {view.action.action} · {view.action.outcome === 'pending' ? '结果尚未确认' : view.action.outcome}
          </p>
          <p>{view.action.message}</p>
        </div>
      ) : null}
      {snapshot ? (
        <>
          <div className="grid gap-2">
            <h4 className="font-medium">{snapshot.title}</h4>
            <p>
              {snapshot.state} · {snapshot.draft ? 'Draft' : 'Ready'} · {snapshot.headBranch} → {snapshot.baseBranch}
            </p>
            <p>
              {snapshot.changedFiles} 个文件 · +{snapshot.additions} −{snapshot.deletions}
            </p>
            <p>
              评审：{snapshot.reviewDecision} · 合并：{snapshot.mergeability} / {snapshot.mergeState}
            </p>
            <p>
              未解决评论：{snapshot.unresolvedThreads}
              {snapshot.threadsTruncated ? '（仅前 100 个线程）' : ''}
            </p>
            <p className="text-muted-foreground text-xs break-all">
              Head {snapshot.headSha}
              <br />
              Base {snapshot.baseSha}
            </p>
            {snapshot.body ? (
              <details>
                <summary>PR 描述</summary>
                <p className="mt-2 break-words whitespace-pre-wrap">{snapshot.body}</p>
              </details>
            ) : null}
            <details open>
              <summary>
                检查（{snapshot.checks.length}
                {snapshot.checksTruncated ? '，已截断' : ''}）
              </summary>
              {snapshot.checks.length ? (
                <ul className="mt-2 grid gap-1">
                  {snapshot.checks.map((check, index) => (
                    <li key={index} className="flex flex-wrap justify-between gap-2 break-all">
                      <span>{check.name}</span>
                      <span>{check.status}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>未返回检查。</p>
              )}
            </details>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {snapshot.draft ? (
              <Button size="sm" disabled={busy || !!view?.operationError || !snapshot.canReady || snapshot.state !== 'OPEN'} onClick={() => requestAction('ready')}>
                标记 Ready
              </Button>
            ) : null}
            <Select
              value={snapshot.methods.includes(method) ? method : (snapshot.methods[0] ?? '')}
              onValueChange={(value) => setMethod(value as ForgeMethod)}
              disabled={busy || !snapshot.methods.length}
            >
              <SelectTrigger aria-label="合并方法" className="w-auto">
                <SelectValue placeholder="无可用合并方法" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {snapshot.methods.map((method) => (
                    <SelectItem key={method} value={method}>
                      {methodNames[method]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button size="sm" disabled={busy || !!view?.operationError || !snapshot.mergeReady || !snapshot.methods.length} onClick={() => requestAction('merge')}>
              合并 PR
            </Button>
          </div>
          {view?.operationError ? (
            <p role="status" className="text-muted-foreground text-xs">
              {view.operationError}
            </p>
          ) : null}
          <div className="grid gap-3 border-t pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-medium">远端文件 Diff</h4>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const value = await window.harness!.readForgeDiff({ ...target, bindingId: binding!.id, headSha: snapshot.headSha })
                    setDiff({ key, value })
                    setSelected('')
                    setFileText(null)
                  })
                }
              >
                读取远端 Diff
              </Button>
            </div>
            {currentDiff?.error ? <p role="alert">{currentDiff.error.message}</p> : null}
            {currentDiff?.limited ? <p role="status">文件列表最多显示 300 项。</p> : null}
            {currentDiff?.files.length ? (
              <Select
                value={file?.path ?? ''}
                onValueChange={(value) => {
                  fileRequest.current = null
                  setFileRead({ key: '', busy: false, error: '' })
                  setSelected(value)
                  setFileText(null)
                }}
              >
                <SelectTrigger aria-label="PR 文件" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {currentDiff.files.map((file) => (
                      <SelectItem key={file.path} value={file.path}>
                        {file.path} · +{file.additions} −{file.deletions}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            ) : null}
            {file ? (
              <ForgeFileView
                file={file}
                busy={busy || (fileRead.key === fileKey && fileRead.busy)}
                read={(side): void => {
                  void readFile(side)
                }}
              />
            ) : null}
            {fileRead.key === fileKey && fileRead.error ? <p role="alert">{fileRead.error}</p> : null}
            {fileText && [JSON.stringify([fileKey, 'head', snapshot.headSha]), JSON.stringify([fileKey, 'base', snapshot.baseSha])].includes(fileText.key) ? (
              <div className="grid min-w-0 gap-2">
                <p className="text-xs break-all">{fileText.label}</p>
                {fileText.value.error ? <p role="alert">{fileText.value.error.message}</p> : <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">{fileText.value.text}</pre>}
              </div>
            ) : null}
          </div>
        </>
      ) : null}
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
      >
        <DialogContent {...focus}>
          <DialogHeader>
            <DialogTitle>{confirm?.action === 'merge' ? '确认合并 PR' : '确认标记 Ready'}</DialogTitle>
            <DialogDescription>此操作将立即修改 GitHub 上的 PR。</DialogDescription>
          </DialogHeader>
          <p className="text-sm break-all">{binding?.ref ? forgeReferenceUrl(binding.ref) : ''}</p>
          <p className="text-xs break-all">Expected head：{confirm?.headSha}</p>
          {confirm?.method ? <p>合并方法：{methodNames[confirm.method]}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button
              disabled={busy || confirm?.bindingId !== binding?.id || confirm?.headSha !== snapshot?.headSha}
              onClick={() => {
                const input = confirm
                if (!input) return
                setConfirm(null)
                run(async () => {
                  publishView(await window.harness!.actForge(input))
                })
              }}
            >
              确认执行一次
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

const ForgeFileView = ({ file, busy, read }: { file: ForgeFile; busy: boolean; read: (side: 'base' | 'head') => void }): ReactElement => (
  <div className="grid min-w-0 gap-2">
    <p className="break-all">
      {file.previousPath ? `${file.previousPath} → ` : ''}
      {file.path} · {file.status}
    </p>
    {file.patchLimited ? <p role="status">{file.patch === null ? '无文本补丁：可能为二进制、空文件或内容受限。可读取固定提交确认。' : 'GitHub 返回的补丁不完整；可读取固定提交文件。'}</p> : null}
    {file.patch !== null ? (
      <pre aria-label="文件补丁" className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">
        {file.patch.split('\n').map((line, index) => (
          <span key={index} className={`block ${line.startsWith('+') ? 'bg-accent text-accent-foreground' : line.startsWith('-') ? 'text-destructive' : ''}`}>
            {line || ' '}
          </span>
        ))}
      </pre>
    ) : null}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy || file.status === 'added'} onClick={() => read('base')}>
        读取 Base 文件
      </Button>
      <Button size="sm" variant="outline" disabled={busy || file.status === 'removed'} onClick={() => read('head')}>
        读取 Head 文件
      </Button>
    </div>
  </div>
)
