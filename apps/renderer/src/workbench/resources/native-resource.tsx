import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { useResourceAccess } from './resource-catalog.ts'
import { Link } from 'react-router'
import type { NativeSessionView, NativeToolInput, ResourceScope } from '@workspace/shared'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'

const actions = {
  setValue: '设置 AX 控件值',
  click: 'AX 点击',
  typeText: '输入文字',
  pressKey: '按键组合',
  performSecondaryAction: 'AX 动作',
  coordinateClick: '截图坐标点击',
  scroll: '滚动',
  drag: '拖动',
  show: '显示窗口',
  activate: '请求前台',
} as const
type Action = keyof typeof actions

/** This view uses the real main/preload provider and shares its Session with Native tools. */
export const NativeResource = (props: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const access = useResourceAccess(props.scope.projectId)
  return <NativePanel key={JSON.stringify([props.scope, access])} {...props} />
}
const NativePanel = ({ scope, visible }: { scope: ResourceScope; visible: boolean }): ReactElement => {
  const id = useId()
  const [view, setView] = useState<NativeSessionView | null>(null)
  const [selector, setSelector] = useState('')
  const [windowId, setWindowId] = useState('')
  const [action, setAction] = useState<Action>('setValue')
  const [element, setElement] = useState('0')
  const [text, setText] = useState('')
  const [point, setPoint] = useState({ x: '0', y: '0' })
  const [target, setTarget] = useState({ x: '0', y: '0' })
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState('')
  const sequence = useRef({ value: 0 })
  const [error, setError] = useState('')
  const [image, setImage] = useState<{ key: string; src: string; loaded: boolean; error: string } | null>(null)
  useEffect(() => {
    if (!visible) return
    let active = true
    const reads = sequence.current
    const refresh = (): void => {
      const id = ++reads.value
      void window
        .harness!.getNativeView(scope)
        .then((next): void => {
          if (active && id === reads.value) {
            setView(next)
            setReadError('')
          }
        })
        .catch((error: unknown): void => {
          if (active && id === reads.value) setReadError(String(error))
        })
    }
    const unsubscribe = window.harness!.onNativeChanged(refresh)
    refresh()
    return (): void => {
      active = false
      reads.value++
      unsubscribe()
    }
  }, [scope, visible])
  const ref = view?.lastResult?.screenshot
  const imageKey = JSON.stringify([scope, ref, view?.observation?.snapshotId])
  const currentImage = image?.key === imageKey ? image : null
  useEffect(() => {
    let active = true
    if (visible && ref)
      void window
        .harness!.getNativeImage({ scope, ref })
        .then((value): void => {
          if (active) setImage({ key: imageKey, src: `data:${value.mediaType};base64,${value.data}`, loaded: false, error: '' })
        })
        .catch((): void => {
          if (active) setImage({ key: imageKey, src: '', loaded: false, error: '截图读取失败，请重新截取窗口。' })
        })
    return (): void => {
      active = false
    }
  }, [imageKey, visible]) // eslint-disable-line react-hooks/exhaustive-deps -- The key covers scope, image content and observation identity.
  const run = async (input: NativeToolInput): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await window.harness!.executeNative({ scope, input })
      if (input.method === 'getApp') setWindowId('')
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : '原生操作失败。')
      if (input.method === 'getState') setWindowId('')
    } finally {
      const id = ++sequence.current.value
      try {
        const next = await window.harness!.getNativeView(scope)
        if (id === sequence.current.value) {
          setView(next)
          setReadError('')
        }
      } catch (error: unknown) {
        if (id === sequence.current.value) setReadError(error instanceof Error ? error.message : '会话资源已失效。')
      } finally {
        setBusy(false)
      }
    }
  }
  const observed = view?.observation
  const windowStillObserved = observed?.windows.some((row) => row.windowId === Number(windowId))
  const selectedWindow = windowStillObserved ? Number(windowId) : (observed?.windowId ?? observed?.focusedWindowId ?? observed?.windows[0]?.windowId)
  const appHandle = view?.appHandle
  const coordinate = ['coordinateClick', 'scroll', 'drag'].includes(action)
  const screenshot = view?.lastResult?.value
  const screenshotId = screenshot && typeof screenshot === 'object' && !Array.isArray(screenshot) && typeof screenshot.screenshotId === 'string' ? screenshot.screenshotId : undefined
  const perform = (): void => {
    if (!appHandle || !observed || (coordinate && !currentImage?.loaded)) return
    const params = { appHandle, snapshotId: observed.snapshotId }
    if (action === 'setValue') void run({ method: 'setValue', params: { ...params, elementIndex: Number(element), value: text } })
    else if (action === 'click') void run({ method: 'click', params: { ...params, elementIndex: Number(element) } })
    else if (action === 'performSecondaryAction') void run({ method: 'performSecondaryAction', params: { ...params, elementIndex: Number(element), action: text } })
    else if (action === 'typeText' && selectedWindow) void run({ method: 'typeText', params: { ...params, windowId: selectedWindow, text } })
    else if (action === 'pressKey' && selectedWindow) void run({ method: 'pressKey', params: { ...params, windowId: selectedWindow, key: text } })
    else if (action === 'activate') void run({ method: 'activate', params: { ...params, reason: text } })
    else if (action === 'show') void run({ method: 'show', params: { ...params, ...(selectedWindow ? { windowId: selectedWindow } : {}) } })
    else if (selectedWindow && screenshotId) {
      const position = { ...params, windowId: selectedWindow, screenshotId }
      if (action === 'coordinateClick') void run({ method: 'click', params: { ...position, x: Number(point.x), y: Number(point.y) } })
      else if (action === 'scroll') void run({ method: 'scroll', params: { ...position, x: Number(point.x), y: Number(point.y), deltaLinesX: Number(target.x), deltaLinesY: Number(target.y) } })
      else if (action === 'drag') void run({ method: 'drag', params: { ...position, fromX: Number(point.x), fromY: Number(point.y), toX: Number(target.x), toY: Number(target.y) } })
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">原生应用</h3>
        <Button asChild variant="link" size="sm">
          <Link viewTransition to="/settings?tab=native">
            应用与系统权限
          </Link>
        </Button>
      </div>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-app`}>应用名称、Bundle ID 或路径</FieldLabel>
          <Input id={`${id}-app`} value={selector} onChange={(event) => setSelector(event.target.value)} />
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !selector.trim()} onClick={() => void run({ method: 'getApp', params: { selector: selector.trim() } })}>
          选择应用
        </Button>
        <Button
          variant="outline"
          disabled={!appHandle || busy}
          onClick={() => {
            if (appHandle) void run({ method: 'getState', params: { appHandle, ...(windowStillObserved ? { windowId: Number(windowId) } : {}), details: true } })
          }}
        >
          观察 AX
        </Button>
        <Button
          variant="outline"
          disabled={!appHandle || !observed || !selectedWindow || busy}
          onClick={() => {
            if (appHandle && observed && selectedWindow) void run({ method: 'screenshot', params: { appHandle, snapshotId: observed.snapshotId, windowId: selectedWindow } })
          }}
        >
          截取窗口
        </Button>
        <Button
          variant="outline"
          disabled={!appHandle && !busy}
          onClick={() => {
            void window.harness!.cancelNative(scope).catch((error: unknown) => setError(String(error)))
          }}
        >
          停止并释放
        </Button>
      </div>
      {view?.selection ? (
        <p className="text-sm">
          应用已授权 · {view.selection.identity.name} · {view.selection.bundleId ?? view.selection.identity.executablePath} · PID {view.selection.pid}
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">先在权限页授权应用，再选择并观察。</p>
      )}
      {observed ? (
        <>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`${id}-window`}>窗口</FieldLabel>
              <Select value={selectedWindow ? String(selectedWindow) : ''} onValueChange={setWindowId}>
                <SelectTrigger id={`${id}-window`}>
                  <SelectValue placeholder="选择观察到的窗口" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {observed.windows.map((row) => (
                      <SelectItem key={row.windowId} value={String(row.windowId)}>
                        {row.title || row.appName} · {row.windowId} · {row.bounds.width} × {row.bounds.height}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          <pre className="max-h-96 overflow-auto rounded-md border p-3 text-xs whitespace-pre-wrap">{observed.tree || '该窗口未公开 AX 控件。'}</pre>
          {observed.truncated ? (
            <p role="status" className="text-muted-foreground text-sm">
              AX 树达到数量或深度上限。
            </p>
          ) : null}
        </>
      ) : null}
      {ref && observed ? (
        currentImage?.src ? (
          <img
            key={imageKey}
            src={currentImage.src}
            alt="最近原生窗口截图"
            className="max-h-96 max-w-full self-start rounded border object-contain"
            onLoad={(): void => setImage((saved) => (saved?.key === imageKey ? { ...saved, loaded: true } : saved))}
            onError={(): void => setImage((saved) => (saved?.key === imageKey ? { ...saved, src: '', loaded: false, error: '截图无法显示，请重新截取窗口。' } : saved))}
          />
        ) : (
          <p role="status" className="text-muted-foreground text-sm">
            {currentImage?.error || '正在读取截图…'}
          </p>
        )
      ) : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-action`}>操作</FieldLabel>
          <Select value={action} onValueChange={(value) => setAction(value as Action)}>
            <SelectTrigger id={`${id}-action`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {Object.entries(actions).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {['setValue', 'click', 'performSecondaryAction'].includes(action) ? (
          <Field>
            <FieldLabel htmlFor={`${id}-index`}>AX 元素编号</FieldLabel>
            <Input id={`${id}-index`} type="number" min="0" value={element} onChange={(event) => setElement(event.target.value)} />
          </Field>
        ) : null}
        {coordinate ? (
          <div className="grid grid-cols-2 gap-2">
            {[
              ['x', point.x, (x: string): void => setPoint({ ...point, x })],
              ['y', point.y, (y: string): void => setPoint({ ...point, y })],
              ...(action === 'drag' || action === 'scroll'
                ? [
                    [action === 'scroll' ? '水平滚动行数' : '目标 x', target.x, (x: string): void => setTarget({ ...target, x })],
                    [action === 'scroll' ? '垂直滚动行数' : '目标 y', target.y, (y: string): void => setTarget({ ...target, y })],
                  ]
                : []),
            ].map(([label, value, setter]) => (
              <Field key={String(label)}>
                <FieldLabel htmlFor={`${id}-${label}`}>{String(label)}</FieldLabel>
                <Input
                  id={`${id}-${label}`}
                  type="number"
                  value={String(value)}
                  onChange={(event) => {
                    if (typeof setter === 'function') setter(event.target.value)
                  }}
                />
              </Field>
            ))}
          </div>
        ) : null}
        {!['click', 'coordinateClick', 'scroll', 'drag', 'show'].includes(action) ? (
          <Field>
            <FieldLabel htmlFor={`${id}-text`}>
              {action === 'activate' ? '需要前台的原因' : action === 'performSecondaryAction' ? '观察到的 AX 动作名称' : action === 'pressKey' ? '按键组合（例如 cmd+a）' : '文字 / 控件值'}
            </FieldLabel>
            <Textarea id={`${id}-text`} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
        ) : null}
      </FieldGroup>
      <Button className="self-start" disabled={busy || !observed || (coordinate && (!screenshotId || !currentImage?.loaded))} onClick={perform}>
        派发操作
      </Button>
      <p role="status" className="text-muted-foreground text-sm">
        {busy
          ? '原生操作处理中…'
          : view?.lastResult && typeof view.lastResult.value === 'object' && view.lastResult.value && !Array.isArray(view.lastResult.value) && view.lastResult.value.dispatched
            ? '已派发，尚未验证。请重新观察控件；取消后可能存在部分效果，不会自动重试。'
            : observed
              ? '已读取观察。操作后需再次观察验证效果。'
              : '需要新的观察才能继续输入。'}
      </p>
      {error || readError || view?.error ? (
        <Alert variant="destructive">
          <AlertDescription>{error || readError || view?.error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}
