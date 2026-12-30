import type { ReactElement } from 'react'
import { Skeleton } from '@workspace/ui/components/skeleton'

/** Card-shaped schedule placeholders matching the bordered schedule/trigger card layout. */
export const ScheduleListSkeleton = ({ label, count: countInput }: { label: string; count?: number }): ReactElement => {
  const count = countInput === undefined ? 2 : countInput
  return (
    <div role="status" aria-label={label} aria-busy="true" className="flex flex-col gap-3">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="grid min-w-0 gap-3 rounded-xl border p-4" aria-hidden="true">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-14 w-full rounded-md" />
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-8 w-20 rounded-md" />
            <Skeleton className="h-8 w-16 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  )
}
