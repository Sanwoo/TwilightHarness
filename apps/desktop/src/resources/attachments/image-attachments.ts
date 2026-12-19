import { createImageAttachmentsStore, type ImageAttachments } from './image-attachments-store.ts'

export type { ImageAttachments } from './image-attachments-store.ts'

/** Profile-wide immutable objects outlive Sessions; cache files may be removed and rebuilt. */
export const createImageAttachments = (root: string, cache: string): ImageAttachments => createImageAttachmentsStore(root, cache)
