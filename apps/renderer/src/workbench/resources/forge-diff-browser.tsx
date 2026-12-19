import type { ForgeDiff, ForgeScope, ForgeText, ForgeView } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { ForgeFileView } from './forge-file-view.tsx'
import { desktopClient } from '../../app/clients/resources.ts'

type ForgeSnapshot = NonNullable<ForgeView['snapshot']>
type ForgeFile = ForgeDiff['files'][number]

interface ForgeFileReadParams {
  file: ForgeFile
  fileKey: string
  target: ForgeScope
  bindingId: string
  snapshot: ForgeSnapshot
  side: 'head' | 'base'
  fileRequest: { current: object | null }
  setFileText: (text: { key: string; label: string; value: ForgeText } | null) => void
  setFileRead: (update: (saved: { key: string; busy: boolean; error: string }) => { key: string; busy: boolean; error: string }) => void
}

const readForgeSide = async ({ file, fileKey, target, bindingId, snapshot, side, fileRequest, setFileText, setFileRead }: ForgeFileReadParams): Promise<void> => {
  const request = {}
  fileRequest.current = request
  const commit = side === 'head' ? snapshot.headSha : snapshot.baseSha
  const identity = JSON.stringify([fileKey, side, commit])
  setFileRead(() => ({ key: fileKey, busy: true, error: '' }))
  setFileText(null)
  try {
    const value = await desktopClient.readForgeFile({ ...target, bindingId, headSha: snapshot.headSha, path: file.path, side, commit })
    if (fileRequest.current === request) setFileText({ key: identity, label: `${side === 'head' ? file.path : (file.previousPath ?? file.path)} @ ${commit}`, value })
  } catch (error: unknown) {
    if (fileRequest.current === request) setFileRead(() => ({ key: fileKey, busy: false, error: ipcErrorMessage(error, 'Forge 请求未完成，请刷新。') }))
  } finally {
    if (fileRequest.current === request) {
      fileRequest.current = null
      setFileRead((saved) => ({ ...saved, busy: false }))
    }
  }
}

const ForgeDiffReadButton = ({
  target,
  bindingId,
  snapshot,
  busy,
  run,
  onLoaded,
}: {
  target: ForgeScope
  bindingId: string
  snapshot: ForgeSnapshot
  busy: boolean
  run: (action: () => Promise<void>) => void
  onLoaded: (value: ForgeDiff) => void
}): ReactElement => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h4 className="font-medium">远端文件 Diff</h4>
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() =>
        run(async () => {
          onLoaded(await desktopClient.readForgeDiff({ ...target, bindingId, headSha: snapshot.headSha }))
        })
      }
    >
      读取远端 Diff
    </Button>
  </div>
)

const ForgeDiffSelect = ({ files, value, onSelect }: { files: ForgeDiff['files']; value: string; onSelect: (value: string) => void }): ReactElement => (
  <Select value={value} onValueChange={onSelect}>
    <SelectTrigger aria-label="PR 文件" className="w-full">
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      <SelectGroup>
        {files.map((file) => (
          <SelectItem key={file.path} value={file.path}>
            {file.path} · +{file.additions} −{file.deletions}
          </SelectItem>
        ))}
      </SelectGroup>
    </SelectContent>
  </Select>
)

const ForgeDiffText = ({ snapshot, fileKey, fileText }: { snapshot: ForgeSnapshot; fileKey: string; fileText: { key: string; label: string; value: ForgeText } }): ReactElement | null =>
  [JSON.stringify([fileKey, 'head', snapshot.headSha]), JSON.stringify([fileKey, 'base', snapshot.baseSha])].includes(fileText.key) ? (
    <div className="grid min-w-0 gap-2">
      <p className="text-xs break-all">{fileText.label}</p>
      {fileText.value.error ? <p role="alert">{fileText.value.error.message}</p> : <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-xs">{fileText.value.text}</pre>}
    </div>
  ) : null

/** Owns one snapshot's remote diff selection and fixed-commit file reads. */
export const ForgeDiffBrowser = ({
  target,
  bindingId,
  snapshot,
  busy,
  run,
}: {
  target: ForgeScope
  bindingId: string
  snapshot: ForgeSnapshot
  busy: boolean
  run: (action: () => Promise<void>) => void
}): ReactElement => {
  const key = JSON.stringify([bindingId, snapshot.headSha, snapshot.baseSha])
  const [diff, setDiff] = useState<{ key: string; value: ForgeDiff } | null>(null)
  const [selected, setSelected] = useState('')
  const [fileText, setFileText] = useState<{ key: string; label: string; value: ForgeText } | null>(null)
  const [fileRead, setFileRead] = useState<{ key: string; busy: boolean; error: string }>({ key: '', busy: false, error: '' })
  const fileRequest = useRef<object | null>(null)
  const currentDiff = diff?.key === key ? diff.value : null
  const file = currentDiff?.files.find((row) => row.path === selected) ?? currentDiff?.files[0]
  const fileKey = JSON.stringify([target, key, file?.path])
  useLayoutEffect(() => {
    fileRequest.current = null
    return (): void => {
      fileRequest.current = null
    }
  }, [fileKey])
  const readFile = (side: 'head' | 'base'): void => {
    if (file) void readForgeSide({ file, fileKey, target, bindingId, snapshot, side, fileRequest, setFileText, setFileRead })
  }
  const selectFile = (value: string): void => {
    fileRequest.current = null
    setFileRead({ key: '', busy: false, error: '' })
    setSelected(value)
    setFileText(null)
  }
  return (
    <div className="grid gap-3 border-t pt-3">
      <ForgeDiffReadButton
        target={target}
        bindingId={bindingId}
        snapshot={snapshot}
        busy={busy}
        run={run}
        onLoaded={(value): void => {
          setDiff({ key, value })
          setSelected('')
          setFileText(null)
        }}
      />
      {currentDiff?.error ? <p role="alert">{currentDiff.error.message}</p> : null}
      {currentDiff?.limited ? <p role="status">文件列表最多显示 300 项。</p> : null}
      {currentDiff?.files.length ? <ForgeDiffSelect files={currentDiff.files} value={file?.path ?? ''} onSelect={selectFile} /> : null}
      {file ? <ForgeFileView file={file} busy={busy || (fileRead.key === fileKey && fileRead.busy)} read={readFile} /> : null}
      {fileRead.key === fileKey && fileRead.error ? <p role="alert">{fileRead.error}</p> : null}
      {fileText ? <ForgeDiffText snapshot={snapshot} fileKey={fileKey} fileText={fileText} /> : null}
    </div>
  )
}
