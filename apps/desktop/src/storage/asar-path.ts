import { fileURLToPath, pathToFileURL } from 'node:url'

/** Only the app archive path component changes; ordinary names and already unpacked paths stay intact. */
export const unpackedPath = (path: string): string => path.replace(/(^|[\\/])app\.asar(?=[\\/]|$)/u, '$1app.asar.unpacked')

export const unpackedFileUrl = (url: URL): string => pathToFileURL(unpackedPath(fileURLToPath(url))).href
