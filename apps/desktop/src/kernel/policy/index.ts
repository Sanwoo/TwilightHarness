/**
 * Module: kernel/policy
 * Responsibility: pure trusted-confirmation request builders grouped by domain.
 * Boundary: depends only on shared DTOs and pure helpers; no Electron, app or domain runtime imports.
 */
export type * from './shared.ts'
export * from './execution.ts'
export * from './files.ts'
export * from './native.ts'
export * from './plugins.ts'
export * from './capabilities.ts'
export * from './models.ts'
export * from './automation.ts'
