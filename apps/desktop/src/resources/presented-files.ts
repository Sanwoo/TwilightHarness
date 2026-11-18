import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { PresentedEvent, PresentedFile, Resource, ResourceList } from '@workspace/shared'
import { resourceKey } from '@workspace/shared/resources'

/** Identity follows the owning Session and complete source path, independently of repeated declarations. */
export const presentedResource = (sessionId: string, path: string): Extract<Resource, { kind: 'presented-file' }> => ({
  kind: 'presented-file',
  sessionId,
  id: createHash('sha256').update(`${sessionId}\0${path}`).digest('hex'),
})

export const presentedRows = (events: readonly PresentedEvent[], turnId?: string): ResourceList => {
  const rows = new Map<string, ResourceList[number]>()
  for (const event of events) {
    if (turnId && event.turnId !== turnId) continue
    for (const file of event.files) {
      const resource = presentedResource(event.sessionId, file.path)
      rows.set(resourceKey(resource), { resource, title: basename(file.path).slice(0, 160), presented: { ...file, turnId: event.turnId } })
    }
  }
  return [...rows.values()].slice(0, 1000)
}

export const findPresentedFile = (events: readonly PresentedEvent[], resource: Extract<Resource, { kind: 'presented-file' }>): PresentedFile | undefined =>
  events
    .filter((event) => event.sessionId === resource.sessionId)
    .flatMap((event) => event.files)
    .find((file) => presentedResource(resource.sessionId, file.path).id === resource.id)
