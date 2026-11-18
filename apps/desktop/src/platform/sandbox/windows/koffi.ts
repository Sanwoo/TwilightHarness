import { createRequire } from 'node:module'
import type koffi from 'koffi'

export type Koffi = typeof koffi
const require = createRequire(import.meta.url)
let value: Koffi | undefined

/** Load native bindings only when a Windows operation actually needs them. */
export const requireKoffi = (): Koffi => (value ??= require('koffi') as Koffi)
