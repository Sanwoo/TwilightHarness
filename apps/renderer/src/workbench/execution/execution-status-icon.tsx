/** Semantic execution status icon presentation. */
import { Check, Circle, CircleAlert, LoaderCircle } from 'lucide-react'
import type { ReactElement } from 'react'

/** Render a semantic status icon; pending records do not imply an unacknowledged effect has completed. */
export const StatusIcon = ({ status }: { status: string }): ReactElement =>
  status === 'completed' ? (
    <Check aria-hidden="true" />
  ) : status === 'running' || status === 'stopping' ? (
    <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
  ) : status === 'error' || status === 'requires_review' ? (
    <CircleAlert aria-hidden="true" />
  ) : (
    <Circle aria-hidden="true" />
  )
