/**
 * Module: app/lifecycle/registry
 * Responsibility: ordered, dependency-aware, idempotent shutdown steps and finalizers.
 * Boundary: owns only lifecycle ordering; services own their own teardown.
 */
export type LifecycleScope = 'app' | 'profile' | 'window'

/** Declarative ownership description. Order is a shared cross-domain priority; dependencies refine it. */
export interface LifecycleServiceDescriptor {
  id: string
  scope: LifecycleScope
  /** Lower values stop earlier. */
  order: number
  /** Named services that must finish stopping before this one starts. */
  dependencies?: string[]
  stop: () => unknown
  finalize?: () => unknown
}

/** Ordered idempotent teardown registry with dependency sorting and finalizers. */
export interface LifecycleRegistry {
  /** Register a named teardown action at an explicit order shared across ownership domains. */
  register: (order: number, name: string, stop: () => unknown) => void
  /** Register a scoped service with dependency-ordered, idempotent teardown. */
  registerService: (descriptor: LifecycleServiceDescriptor) => void
  has: (name: string) => boolean
  completedCount: () => number
  /** Continue from the first unfinished ordered stop; completed actions never run twice. */
  run: (onProgress?: (name: string, completed: number) => void) => Promise<void>
  /** Register cleanup that runs after the ordered stops even when a failed quit is forced. */
  registerFinalizer: (name: string, stop: () => unknown) => void
  runFinalizers: () => Promise<void>
}

/** Shared quit ordering for services owned by the main process, window and profile controller. */
export const quitOrder = {
  profileShutdown: 10,
  speechClose: 20,
  primaryRuntimeCancel: 30,
  pluginsClose: 40,
  pluginToolRelease: 50,
  nativeClose: 60,
  processesClose: 70,
  windowIpcDispose: 80,
  storageDrain: 90,
  pluginHostDispose: 100,
  primaryRuntimeClose: 110,
} as const

interface LifecycleEntry {
  order: number
  name: string
  sequence: number
  dependencies: string[]
  stop: () => unknown
}

/** Validate and dependency-sort registered lifecycle steps before shutdown. */
const sortLifecycleEntries = (entries: LifecycleEntry[]): LifecycleEntry[] => {
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  for (const entry of entries) for (const dependency of entry.dependencies) if (!byName.has(dependency)) throw new Error(`Unknown lifecycle dependency: ${entry.name} -> ${dependency}`)
  const pending = [...entries].sort((left, right) => left.order - right.order || left.sequence - right.sequence)
  const finished = new Set<string>()
  const ordered: LifecycleEntry[] = []
  while (pending.length) {
    const index = pending.findIndex((entry) => entry.dependencies.every((dependency) => finished.has(dependency)))
    if (index < 0) throw new Error(`Lifecycle dependency cycle: ${pending.map((entry) => entry.name).join(', ')}`)
    const [entry] = pending.splice(index, 1)
    if (!entry) continue
    ordered.push(entry)
    finished.add(entry.name)
  }
  return ordered
}

/** Create an isolated lifecycle registry for one application or test instance. */
export const createLifecycleRegistry = (): LifecycleRegistry => {
  const entries: LifecycleEntry[] = []
  const finalizers: { name: string; stop: () => unknown }[] = []
  const names = new Set<string>()
  let sequence = 0
  let completed = 0

  const add = (order: number, name: string, stop: () => unknown, dependencies: string[] = []): void => {
    if (completed > 0) throw new Error('Cannot register lifecycle steps after shutdown started')
    if (names.has(name)) throw new Error(`Duplicate lifecycle step: ${name}`)
    if (dependencies.includes(name)) throw new Error(`Lifecycle step depends on itself: ${name}`)
    names.add(name)
    sequence++
    entries.push({ order, name, stop, sequence, dependencies })
  }

  return {
    register: (order, name, stop) => add(order, name, stop),
    registerService: (descriptor) => {
      add(descriptor.order, descriptor.id, descriptor.stop, descriptor.dependencies ?? [])
      if (descriptor.finalize) {
        const finalizerName = `${descriptor.id}-finalize`
        if (finalizers.some((entry) => entry.name === finalizerName)) throw new Error(`Duplicate lifecycle finalizer: ${finalizerName}`)
        finalizers.push({ name: finalizerName, stop: descriptor.finalize })
      }
    },
    has: (name) => names.has(name),
    completedCount: () => completed,
    run: async (onProgress) => {
      const ordered = sortLifecycleEntries(entries)
      while (completed < ordered.length) {
        const step = ordered[completed]!
        await step.stop()
        completed++
        onProgress?.(step.name, completed)
      }
    },
    registerFinalizer: (name, stop) => {
      if (finalizers.some((entry) => entry.name === name)) throw new Error(`Duplicate lifecycle finalizer: ${name}`)
      finalizers.push({ name, stop })
    },
    runFinalizers: async () => {
      for (const finalizer of finalizers) await finalizer.stop()
    },
  }
}
