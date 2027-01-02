/** Presentational controls, observation view, screenshot and action form for native resources. */
import { PlainCodeBlock } from '../markdown/code-block-view.tsx'

import type { ReactElement } from 'react'
import { Link } from 'react-router'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Textarea } from '@workspace/ui/components/textarea'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { desktopClient } from '../../app/clients/resources.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { nativeActions, type NativeAction, type NativeResourceController } from './native-resource-state.ts'

/** Native panel heading with permission-page shortcut. */
export const NativeHeader = (): ReactElement => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h3 className="font-medium">原生应用</h3>
    <Button asChild variant="link" size="sm">
      <Link viewTransition to="/settings?tab=native">
        系统权限
      </Link>
    </Button>
  </div>
)

/** Application identity input for selecting a native target. */
export const NativeApplicationField = ({ controller }: { controller: NativeResourceController }): ReactElement => (
  <FieldGroup>
    <Field>
      <FieldLabel htmlFor={`${controller.id}-app`}>应用名称、Bundle ID 或路径</FieldLabel>
      <Input id={`${controller.id}-app`} value={controller.selector} onChange={(event) => controller.setSelector(event.target.value)} />
    </Field>
  </FieldGroup>
)

/** Selection, observation, screenshot and release buttons. */
export const NativeSessionButtons = ({ controller }: { controller: NativeResourceController }): ReactElement => {
  const { busy, selector, appHandle, observed, windowStillObserved, windowId, selectedWindow, scope, run, setError } = controller
  return (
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
          void desktopClient.cancelNative(scope).catch((error: unknown) => setError(ipcErrorMessage(error, '取消原生操作失败，请刷新后重试。')))
        }}
      >
        停止并释放
      </Button>
    </div>
  )
}

/** Selection identity summary. */
export const NativeAuthorizationSummary = ({ controller }: { controller: NativeResourceController }): ReactElement =>
  controller.view?.selection ? (
    <p className="text-sm">
      已选择应用 · {controller.view.selection.identity.name} · {controller.view.selection.bundleId ?? controller.view.selection.identity.executablePath ?? controller.view.selection.identity.id} · PID{' '}
      {controller.view.selection.pid}
    </p>
  ) : (
    <p className="text-muted-foreground text-sm">可直接选择应用，观察并操作。</p>
  )

/** Observed window picker, AX tree and truncation notice. */
export const NativeObservationPanel = ({ controller }: { controller: NativeResourceController }): ReactElement | null => {
  const { id, observed, selectedWindow, setWindowId } = controller
  if (!observed) return null
  return (
    <>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-window`}>窗口</FieldLabel>
          <SelectControl
            id={`${id}-window`}
            placeholder="选择观察到的窗口"
            value={selectedWindow ? String(selectedWindow) : ''}
            onValueChange={setWindowId}
            options={observed.windows.map((row) => ({
              value: String(row.windowId),
              label: `${row.title || row.appName} · ${row.windowId} · ${row.bounds.width} × ${row.bounds.height}`,
            }))}
          />
        </Field>
      </FieldGroup>
      <PlainCodeBlock text={observed.tree || '该窗口未公开 AX 控件。'} className="max-h-96 overflow-y-auto" />
      {observed.truncated ? (
        <p role="status" className="text-muted-foreground text-sm">
          AX 树达到数量或深度上限。
        </p>
      ) : null}
    </>
  )
}

/** Screenshot image with load/error state over the latest observation. */
export const NativeScreenshotPanel = ({ controller }: { controller: NativeResourceController }): ReactElement | null => {
  const { view, observed, imageKey, currentImage, setImage } = controller
  const ref = view?.lastResult?.screenshot
  if (!ref || !observed) return null
  return currentImage?.src ? (
    <img
      key={imageKey}
      src={currentImage.src}
      alt="最近原生窗口截图"
      className="max-h-96 max-w-full self-start rounded border object-contain"
      onLoad={(): void => setImage((saved) => (saved?.key === imageKey ? { ...saved, loaded: true } : saved))}
      onError={(): void => setImage((saved) => (saved?.key === imageKey ? { ...saved, src: '', loaded: false, error: '截图无法显示，请重新截取窗口。' } : saved))}
    />
  ) : currentImage?.error ? (
    <p role="status" className="text-muted-foreground text-sm">
      {currentImage.error}
    </p>
  ) : (
    <Skeleton className="h-48 w-full max-w-xl rounded border" role="status" aria-busy="true" aria-label="正在读取截图…" />
  )
}

const NativeActionSelect = ({ controller }: { controller: NativeResourceController }): ReactElement => (
  <Field>
    <FieldLabel htmlFor={`${controller.id}-action`}>操作</FieldLabel>
    <SelectControl
      id={`${controller.id}-action`}
      value={controller.action}
      onValueChange={(value) => controller.setAction(value as NativeAction)}
      options={Object.entries(nativeActions).map(([value, label]) => ({ value, label }))}
    />
  </Field>
)

const NativeElementField = ({ controller }: { controller: NativeResourceController }): ReactElement | null =>
  ['setValue', 'click', 'performSecondaryAction'].includes(controller.action) ? (
    <Field>
      <FieldLabel htmlFor={`${controller.id}-index`}>AX 元素编号</FieldLabel>
      <Input id={`${controller.id}-index`} type="number" min="0" value={controller.element} onChange={(event) => controller.setElement(event.target.value)} />
    </Field>
  ) : null

const NativeCoordinateFields = ({ controller }: { controller: NativeResourceController }): ReactElement | null => {
  const { id, action, point, target, setPoint, setTarget } = controller
  if (!controller.coordinate) return null
  const fields: { label: string; value: string; set: (value: string) => void }[] = [
    { label: 'x', value: point.x, set: (x: string): void => setPoint({ ...point, x }) },
    { label: 'y', value: point.y, set: (y: string): void => setPoint({ ...point, y }) },
    ...(action === 'drag' || action === 'scroll'
      ? [
          { label: action === 'scroll' ? '水平滚动行数' : '目标 x', value: target.x, set: (x: string): void => setTarget({ ...target, x }) },
          { label: action === 'scroll' ? '垂直滚动行数' : '目标 y', value: target.y, set: (y: string): void => setTarget({ ...target, y }) },
        ]
      : []),
  ]
  return (
    <div className="grid grid-cols-2 gap-2">
      {fields.map(({ label, value, set }) => (
        <Field key={label}>
          <FieldLabel htmlFor={`${id}-${label}`}>{label}</FieldLabel>
          <Input id={`${id}-${label}`} type="number" value={value} onChange={(event) => set(event.target.value)} />
        </Field>
      ))}
    </div>
  )
}

const NativeTextField = ({ controller }: { controller: NativeResourceController }): ReactElement | null => {
  const { id, action, text, setText } = controller
  if (['click', 'coordinateClick', 'scroll', 'drag', 'show'].includes(action)) return null
  return (
    <Field>
      <FieldLabel htmlFor={`${id}-text`}>
        {action === 'activate' ? '需要前台的原因' : action === 'performSecondaryAction' ? '观察到的 AX 动作名称' : action === 'pressKey' ? '按键组合（例如 cmd+a）' : '文字 / 控件值'}
      </FieldLabel>
      <Textarea id={`${id}-text`} value={text} onChange={(event) => setText(event.target.value)} />
    </Field>
  )
}

/** Action-specific input fields and dispatch button. */
export const NativeActionPanel = ({ controller }: { controller: NativeResourceController }): ReactElement => {
  const { busy, observed, coordinate, screenshotId, currentImage, perform } = controller
  return (
    <>
      <FieldGroup>
        <NativeActionSelect controller={controller} />
        <NativeElementField controller={controller} />
        <NativeCoordinateFields controller={controller} />
        <NativeTextField controller={controller} />
      </FieldGroup>
      <Button className="self-start" disabled={busy || !observed || (coordinate && (!screenshotId || !currentImage?.loaded))} onClick={perform}>
        派发操作
      </Button>
    </>
  )
}

/** Current dispatch, observation and busy status line. */
export const NativeStatusNotice = ({ controller }: { controller: NativeResourceController }): ReactElement => {
  const { busy, view, observed } = controller
  return (
    <p role="status" className="text-muted-foreground text-sm">
      {busy
        ? '原生操作处理中…'
        : view?.lastResult && typeof view.lastResult.value === 'object' && view.lastResult.value && !Array.isArray(view.lastResult.value) && view.lastResult.value.dispatched
          ? '已派发，尚未验证。请重新观察控件；取消后可能存在部分效果，不会自动重试。'
          : observed
            ? '已读取观察。操作后需再次观察验证效果。'
            : '需要新的观察才能继续输入。'}
    </p>
  )
}

/** Destructive alert for dispatch, read and view errors. */
export const NativeErrorNotice = ({ controller }: { controller: NativeResourceController }): ReactElement | null => {
  const message = controller.error || controller.readError || controller.view?.error
  if (!message) return null
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}
