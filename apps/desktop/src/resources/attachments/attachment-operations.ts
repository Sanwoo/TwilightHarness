import { createAttachmentOperationsApi, type AttachmentOperationsContext } from './attachment-operations-api.ts'

/** Bind profile-owned attachments while checking current authority at each operation. */
export const createAttachmentOperations = (options: AttachmentOperationsContext): ReturnType<typeof createAttachmentOperationsApi> => createAttachmentOperationsApi(options)
