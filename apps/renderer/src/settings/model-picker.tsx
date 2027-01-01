/**
 * Module: renderer/settings/model-picker
 * Responsibility: model selection picker wrapper backed by the shared model picker hook.
 * Boundary: reads local model snapshot and owns selection IPC; presentational controls live in model-picker-parts.
 */
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { ReactElement } from 'react'
import { useModelPicker } from './model-picker-hook.tsx'

/** Model chooser for task headers and the new-task composer; selection becomes the profile default selection. */
export const ModelPicker = ({ task }: { task?: { task_id: string; model?: ModelSelection } }): ReactElement | null => {
  const picker = useModelPicker(task)
  if (!picker) return null
  return (
    <div className="model-picker">
      {picker.controls}
      {picker.notices}
    </div>
  )
}
