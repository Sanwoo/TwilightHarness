export interface DesktopBuildStep {
  command: string
  args: string[]
}
/** Development and release builds share the same compiler and resource preparation order. */
export const desktopBuildSteps = ({ development }: { development: boolean }): DesktopBuildStep[] => [
  { command: 'pnpm', args: ['exec', 'tsc', ...(development ? ['--incremental', '--tsBuildInfoFile', 'dist/.dev.tsbuildinfo'] : [])] },
  ...['stage-trusted-skills', 'build-preload', 'execution-resources'].map((script) => ({ command: process.execPath, args: [`scripts/${script}.ts`] })),
]
