/**
 * Module: platform/sandbox/sandbox-session-worker
 * Responsibility: own one initialized SandboxManager instance and its outbound proxy for a single trust domain.
 * Boundary: initialized once from main-provided policy; wraps commands only, never spawns or owns user processes.
 */
import { SandboxManager, SandboxRuntimeConfigSchema, VENDORED_SRT_WIN_EXE, type SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { appendWindowsSandboxEnvironment, replaceWrapperTmpdir } from './sandbox-command.ts'
import { createSandboxConfig, createSandboxWrapConfig } from './sandbox-policy.ts'
import { isSandboxSessionRequest, type SandboxSessionRequest, type SandboxSessionResponse } from './sandbox-session-protocol.ts'

let initialized = false
let shuttingDown = false
let initializing: Promise<void> | undefined
let wrapQueue: Promise<void> = Promise.resolve()
let sessionConfig: SandboxRuntimeConfig | undefined
let sessionPolicy: ProcessPolicy | undefined

const send = (message: SandboxSessionResponse): Promise<void> =>
  new Promise((resolve): void => {
    if (!process.connected) return resolve()
    process.send!(message, (): void => resolve())
  })

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

const failAndExit = (message: string): void => {
  void send({ type: 'fatal', message }).finally((): void => {
    process.exit(1)
  })
}

const shutdown = async (): Promise<void> => {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await wrapQueue
  } catch {
    // The wrap failure was already reported to its caller.
  }
  if (initializing) await initializing.catch((): void => {})
  if (initialized) await SandboxManager.reset().catch((): void => {})
  process.exit(0)
}

const initialize = async (request: Extract<SandboxSessionRequest, { type: 'init' }>): Promise<void> => {
  if (initialized) throw new Error('Sandbox session is already initialized')
  // srt builds the Windows sandbox child environment overlay from this process's PATH.
  // Other controlled variables are not part of srt 0.0.84's Windows --env overlay.
  process.env.PATH = request.path
  const config = SandboxRuntimeConfigSchema.parse(
    createSandboxConfig({
      policy: request.policy,
      sessionTempRoot: request.sessionTempRoot,
      home: request.home,
      builtinReadDenyPaths: request.builtinReadDenyPaths,
      ...(process.platform === 'win32' ? { srtWinPath: VENDORED_SRT_WIN_EXE } : {}),
    }),
  )
  await SandboxManager.initialize(config, undefined, false)
  sessionConfig = config
  sessionPolicy = request.policy
  initialized = true
  if (!shuttingDown) await send({ type: 'ready' })
}

const wrap = (request: Extract<SandboxSessionRequest, { type: 'wrap' }>): Promise<void> =>
  new Promise((resolve): void => {
    wrapQueue = wrapQueue.then(async (): Promise<void> => {
      try {
        if (!initialized || shuttingDown) throw new Error('Sandbox session is not ready')
        // srt derives mandatory deny locations from its process working directory; serialize
        // wraps and point it at the requesting process cwd for this wrap.
        process.chdir(request.cwd)
        const customConfig = sessionConfig && sessionPolicy ? createSandboxWrapConfig(sessionConfig, sessionPolicy, request.privateTempDir) : undefined
        const result = await SandboxManager.wrapWithSandboxArgv(request.command, request.binShell, customConfig, undefined, request.cwd)
        const argv = process.platform === 'win32' ? appendWindowsSandboxEnvironment(result.argv, request.env) : [...result.argv]
        if (process.platform !== 'win32' && request.privateTempDir && argv.length >= 3 && argv[1] === '-c') argv[2] = replaceWrapperTmpdir(argv[2]!, request.privateTempDir, process.platform)
        await send({ type: 'wrapped', id: request.id, argv })
      } catch (error: unknown) {
        await send({ type: 'error', id: request.id, message: errorMessage(error) })
      }
    })
    void wrapQueue.finally(resolve)
  })

const cleanup = (id: number): Promise<void> =>
  new Promise((resolve): void => {
    wrapQueue = wrapQueue.then(async (): Promise<void> => {
      try {
        if (initialized && !shuttingDown) SandboxManager.cleanupAfterCommand()
      } catch (error: unknown) {
        // Cleanup is best-effort after an already-finished command; report but keep the host usable.
        await send({ type: 'error', id, message: errorMessage(error) })
        return
      } finally {
        resolve()
      }
      await send({ type: 'cleaned', id })
    })
    void wrapQueue.finally(resolve)
  })

process.on('message', (message: unknown): void => {
  if (!isSandboxSessionRequest(message)) {
    failAndExit('Invalid sandbox session message')
    return
  }
  if (shuttingDown) return
  if (message.type === 'init') {
    const work = initialize(message)
    initializing = work
    void work
      .catch((error: unknown): void => {
        if (!shuttingDown) failAndExit(errorMessage(error))
      })
      .finally((): void => {
        if (initializing === work) initializing = undefined
      })
    return
  }
  if (message.type === 'wrap') {
    void wrap(message)
    return
  }
  if (message.type === 'cleanup') {
    void cleanup(message.id)
    return
  }
  void shutdown()
})

process.on('disconnect', (): void => {
  void shutdown()
})
process.on('SIGTERM', (): void => {
  void shutdown()
})
process.on('SIGINT', (): void => {
  void shutdown()
})
process.on('uncaughtException', (error: unknown): void => {
  failAndExit(`Sandbox session host crashed: ${errorMessage(error)}`)
})
process.on('unhandledRejection', (error: unknown): void => {
  failAndExit(`Sandbox session host rejected a request: ${errorMessage(error)}`)
})
