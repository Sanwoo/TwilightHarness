/** Accessible toast card used for persistent workspace notifications delivered through Sonner. */
import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'

export type AppToastTone = 'info' | 'loading' | 'success' | 'warning' | 'error'

export interface AppToastAction {
  label: string
  onClick: () => void
  variant?: 'ghost' | 'secondary'
  disabled?: boolean
  busy?: boolean
}

export interface AppToastSpec {
  id: string
  role: 'alert' | 'status'
  tone?: AppToastTone
  message: ReactNode
  title?: string
  actions?: readonly AppToastAction[]
  dismissible?: boolean
  onDismiss?: () => void
}

const toneIcons: Record<AppToastTone, ReactElement> = {
  info: <InfoIcon aria-hidden="true" />,
  loading: <Loader2Icon className="motion-safe:animate-spin" aria-hidden="true" />,
  success: <CircleCheckIcon aria-hidden="true" />,
  warning: <TriangleAlertIcon aria-hidden="true" />,
  error: <OctagonXIcon aria-hidden="true" />,
}

/** Persistent notification card; Sonner owns the live region while long copy wraps instead of clipping. */
export const AppToast = ({
  role,
  tone: toneInput,
  message,
  title,
  actions,
}: {
  role: AppToastSpec['role']
  tone?: AppToastTone | undefined
  message: ReactNode
  title?: string | undefined
  actions?: readonly AppToastAction[] | undefined
}): ReactElement => {
  const tone = toneInput ?? (role === 'alert' ? 'error' : 'info')
  return (
    <div role={role} className="app-toast" data-tone={tone} data-role={role}>
      <span className="app-toast-icon">{toneIcons[tone]}</span>
      <div className="app-toast-message" title={title ?? (typeof message === 'string' ? message : undefined)}>
        {message}
      </div>
      {actions?.length ? (
        <div className="app-toast-actions">
          {actions.map((action) => (
            <Button key={action.label} type="button" variant={action.variant ?? 'secondary'} size="sm" disabled={action.disabled} aria-busy={action.busy} title={action.label} onClick={action.onClick}>
              <span className="app-toast-action-label">{action.label}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export interface AppToastHostProps {
  id: string
  subscribe: (id: string, listener: () => void) => () => void
  readDisplay: (id: string) => AppToastSpec | undefined
  readLatest: (id: string) => AppToastSpec | undefined
}

/** Subscribe one Sonner custom toast to its stable record so updates and actions stay live. */
export const AppToastHost = ({ id, subscribe, readDisplay, readLatest }: AppToastHostProps): ReactElement | null => {
  const spec = useSyncExternalStore(
    (listener) => subscribe(id, listener),
    () => readDisplay(id),
  )
  if (!spec) return null
  const actions = spec.actions?.map((action, index) => ({
    ...action,
    onClick: (): void => readLatest(id)?.actions?.[index]?.onClick(),
  }))
  return <AppToast role={spec.role} tone={spec.tone} message={spec.message} title={spec.title} actions={actions} />
}
