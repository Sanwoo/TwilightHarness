import type { TaskState, JsonValue, BlobRef } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { piToolSchemas } from '@workspace/shared/tasks'
import type { PiReply } from '../runtime/runtime-protocol.ts'
import type { PiResources } from '../agent/pi-resources.ts'

type Resources = Pick<PiResources, 'projectSnapshot' | 'readText'>

interface ContentContext {
  resources: Resources
  task: TaskState
  allowedInputs: string[]
  blob: (text: string) => BlobRef
  corrections: number
  correctionLimit: number
}
interface ContentResult {
  output: ContentOutput
  sources: string[]
  draft: BlobRef | null
  invalidDraft: boolean
}

/** Build a bounded tool reply; persistence and result acknowledgement remain in the broker. */
export const toolReply = (text: string, stop = false, isError = false): PiReply => ({ text, stop, isError })

export interface ContentOutput {
  value: JsonValue
  stop: boolean
  isError: boolean
}
export const contentReply = (value: JsonValue, stop = false, isError = false): ContentOutput => ({ value, stop, isError })

/** Read authorized text or prepare a reply without creating a separate deliverable. */
export const executeContentTool = (name: keyof typeof piToolSchemas, args: unknown, context: ContentContext): ContentResult => {
  const { resources, task, allowedInputs, blob, corrections, correctionLimit } = context
  let output: ContentOutput
  let draft: BlobRef | null = null
  let invalidDraft = false
  const sources: string[] = []
  if (name === 'read_text') {
    const input = parseDto(piToolSchemas.read_text, args)
    try {
      if (!allowedInputs.includes(input.fileId)) throw new Error('Input not authorized')
      const text = resources.readText(task.projectId, input.fileId)
      if (input.offset > text.length) throw new Error('Text range out of bounds')
      sources.push(input.fileId)
      const end = Math.min(text.length, input.offset + input.length)
      output = contentReply({ fileId: input.fileId, offset: input.offset, text: text.slice(input.offset, end), total: text.length, next: end < text.length ? end : null })
    } catch {
      output = contentReply('Authorized text not found or its integrity check failed.', false, true)
    }
  } else if (name === 'search_text') {
    const { query } = parseDto(piToolSchemas.search_text, args)
    const matches: { fileId: string; name: string; offset: number; text: string }[] = []
    const project = resources.projectSnapshot(task.projectId)!
    for (const file of project.files.filter((row): boolean => row.readable && !row.mediaType && allowedInputs.includes(row.id))) {
      const text = resources.readText(task.projectId, file.id)
      sources.push(file.id)
      let offset = text.indexOf(query)
      while (offset >= 0 && matches.length < 40) {
        const start = Math.max(0, offset - 80)
        matches.push({ fileId: file.id, name: file.name, offset: start, text: text.slice(start, start + 320) })
        offset = text.indexOf(query, offset + query.length)
      }
      if (matches.length >= 40) break
    }
    output = contentReply(matches)
  } else if (name === 'submit_text_draft') {
    const input = parseDto(piToolSchemas.submit_text_draft, args)
    invalidDraft = !input.text.trim() || input.text.includes('\0')
    if (!invalidDraft) draft = blob(input.text)
    output = invalidDraft ? contentReply('Reply must contain nonempty plain text; correct and submit again.', corrections >= correctionLimit, true) : contentReply('Reply saved locally.', true)
  } else throw new Error('Unknown content tool')
  return { output, sources, draft, invalidDraft }
}
