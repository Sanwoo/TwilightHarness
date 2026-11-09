// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import type koffi from 'koffi'
import { createLazyRequire } from '../lazy.ts'
export type Koffi = typeof koffi
export const requireKoffi = createLazyRequire<Koffi>('koffi', import.meta.url)
