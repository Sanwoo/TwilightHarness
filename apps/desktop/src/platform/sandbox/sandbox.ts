/**
 * Module: platform/sandbox/sandbox
 * Responsibility: public sandbox facade selecting controlled executables, support probes, Windows setup and per-domain confinement.
 * Boundary: main owns admission, leases and session lifecycle; workers own one initialized SandboxManager and proxy.
 */
export { executablePath, shellExecutable, systemPath } from './sandbox-executable.ts'
export { createSandbox, type ConfinedProcess, type SandboxOptions } from './sandbox-session-manager.ts'
export { getWindowsSandboxSetupStatus, installWindowsSandbox, shutdownWindowsSandboxSetup, uninstallWindowsSandbox } from './sandbox-windows.ts'
