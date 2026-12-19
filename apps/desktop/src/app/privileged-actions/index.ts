/**
 * Renderer-controlled IPC handlers for privilege-sensitive operations.
 * They may lower authority silently, but every expansion is re-checked against current main state
 * and requires the main-owned trusted confirmation surface.
 */

export * from './execution.ts'
export * from './capabilities.ts'
export * from './models.ts'
export * from './tasks.ts'
export * from './automation.ts'
export type { TaskModelSelectionResources } from './models.ts'
