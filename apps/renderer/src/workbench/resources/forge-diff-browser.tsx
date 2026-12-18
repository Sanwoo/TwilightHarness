import type { ForgeDiff, ForgeScope, ForgeText, ForgeView } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { ForgeFileView } from './forge-file-view.tsx'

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
  snapshot: NonNullable<ForgeView['snapshot']>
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
  const readFile = async (side: 'head' | 'base'): Promise<void> => {
    if (!file) return
    const request = {}
    fileRequest.current = request
    const commit = side === 'head' ? snapshot.headSha : snapshot.baseSha
    const identity = JSON.stringify([fileKey, side, commit])
    setFileRead({ key: fileKey, busy: true, error: '' })
    setFileText(null)
    try {
      const value = await window.harness!.readForgeFile({ ...target, bindingId, headSha: snapshot.headSha, path: file.path, side, commit })
      if (fileRequest.current === request) setFileText({ key: identity, label: `${side === 'head' ? file.path : (file.previousPath ?? file.path)} @ ${commit}`, value })
    } catch (error: unknown) {
      if (fileRequest.current === request) setFileRead({ key: fileKey, busy: false, error: ipcErrorMessage(error, 'Forge 请求未完成，请刷新。') })
    } finally {
      if (fileRequest.current === request) {
        fileRequest.current = null
        setFileRead((saved) => ({ ...saved, busy: false }))
      }
    }
  }
  return (
    <div className="grid gap-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">远端文件 Diff</h4>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const value = await window.harness!.readForgeDiff({ ...target, bindingId, headSha: snapshot.headSha })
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
  )
}
