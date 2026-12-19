/**
 * Browser session public contracts and shared mutable state for one isolated context.
 * No personal profile, CDP attachment or cold replay is used.
 */
import type { BrowserDownload, BrowserHandoff, BrowserInput, BrowserObservation, BrowserView, ImageAttachmentRef } from '@workspace/shared/capabilities'
import type { Browser, CDPSession, Download, ElementHandle, LaunchOptions, Page } from 'playwright-core'

/** Imported browser file accepted for durable attachment publication. */
export interface BrowserImport {
  bytes: Buffer
  hash: string
  source: string
  name: string
}

/** Live authority and attachment hooks for one browser action execution. */
export interface BrowserExecution {
  signal: AbortSignal
  guard: () => Promise<void>
  saveImages?: (images: { data: Buffer; mediaType: 'image/png'; name: string }[]) => Promise<ImageAttachmentRef[]>
  upload?: (fileId: string) => { name: string; bytes: Buffer }
}

/** Session construction options supplied by the desktop owner. */
export interface BrowserSessionOptions {
  signal: AbortSignal
  guard: () => Promise<void>
  accept: (input: BrowserImport, signal: AbortSignal) => Promise<BrowserDownload>
  handoff: (state: Omit<BrowserHandoff, 'owner'>) => Promise<void>
  launch?: (options: LaunchOptions) => Promise<Browser>
}

/** Cached element reference with an expiry bound. */
export interface ElementRef {
  element: ElementHandle<HTMLElement | SVGElement>
  expires: number
}

/** One live browser tab and its observation metadata. */
export interface Tab {
  id: string
  page: Page
  version: number
  title: string
  url: string
  refs: Map<string, ElementRef>
  cdp?: CDPSession
  world?: number
  observed: boolean
  dialogOpen: boolean
}

/** Mutable runtime state shared by browser session helper modules. */
export interface BrowserSessionState {
  options: BrowserSessionOptions
  staging: string
  lifetime: AbortController
  tabs: Map<string, Tab>
  downloads: BrowserDownload[]
  screenshots: ImageAttachmentRef[]
  pendingDownloads: Map<Download, Tab>
  collections: Set<Promise<void>>
  browser: Browser | undefined
  active: Tab | undefined
  closed: boolean
  closing: Promise<void> | undefined
  paused: boolean
  busy: boolean
  returning: boolean
  reason: BrowserHandoff['reason']
  actionState: BrowserHandoff['actionState']
  actionDone: Promise<void>
  currentExecution: BrowserExecution | undefined
  downloadError: boolean
  abortListener: () => void
}

/** Public live browser session surface. */
export interface BrowserSession {
  execute: (input: BrowserInput, execution: BrowserExecution) => Promise<BrowserObservation>
  takeover: () => Promise<void>
  close: () => Promise<void>
  resume: () => Promise<BrowserObservation>
  view: () => BrowserView
  diagnostics: () => { version: string; sandbox: true; paused: boolean; closed: boolean }
}
