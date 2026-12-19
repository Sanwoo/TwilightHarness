import type { ForgeMethod, ForgeView } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import type { ReactElement } from 'react'
import { methodNames } from './forge-labels.ts'

const ForgeSnapshotFacts = ({ snapshot }: { snapshot: NonNullable<ForgeView['snapshot']> }): ReactElement => (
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
)

interface ForgeSnapshotProps {
  snapshot: NonNullable<ForgeView['snapshot']>
  operationError?: string | null | undefined
  busy: boolean
  method: ForgeMethod
  onMethodChange: (method: ForgeMethod) => void
  onRequestAction: (action: 'ready' | 'merge') => void
}

const ForgeSnapshotActions = ({ snapshot, operationError, busy, method, onMethodChange, onRequestAction }: ForgeSnapshotProps): ReactElement => (
  <>
    <div className="flex flex-wrap items-center gap-2">
      {snapshot.draft ? (
        <Button size="sm" disabled={busy || !!operationError || !snapshot.canReady || snapshot.state !== 'OPEN'} onClick={() => onRequestAction('ready')}>
          标记 Ready
        </Button>
      ) : null}
      <Select
        value={snapshot.methods.includes(method) ? method : (snapshot.methods[0] ?? '')}
        onValueChange={(value) => onMethodChange(value as ForgeMethod)}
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
      <Button size="sm" disabled={busy || !!operationError || !snapshot.mergeReady || !snapshot.methods.length} onClick={() => onRequestAction('merge')}>
        合并 PR
      </Button>
    </div>
    {operationError ? (
      <p role="status" className="text-muted-foreground text-xs">
        {operationError}
      </p>
    ) : null}
  </>
)

/** PR snapshot facts and gated ready/merge controls; actions are confirmed by the parent panel. */
export const ForgeSnapshotSummary = ({ snapshot, operationError, busy, method, onMethodChange, onRequestAction }: ForgeSnapshotProps): ReactElement => (
  <>
    <ForgeSnapshotFacts snapshot={snapshot} />
    <ForgeSnapshotActions snapshot={snapshot} operationError={operationError} busy={busy} method={method} onMethodChange={onMethodChange} onRequestAction={onRequestAction} />
  </>
)
