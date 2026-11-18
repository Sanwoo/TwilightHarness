export interface DesktopBuildStep {
  command: string
  args: string[]
}
/** Development and release builds share the same compiler and resource preparation order. */
export const desktopBuildSteps = ({ development, native }: { development: boolean; native: boolean }): DesktopBuildStep[] => [
  { command: 'pnpm', args: ['exec', 'tsc', ...(development ? ['--incremental', '--tsBuildInfoFile', 'dist/.dev.tsbuildinfo'] : [])] },
  ...['stage-trusted-skills', 'build-preload', 'execution-resources', ...(native ? ['build-native'] : [])].map((script) => ({ command: process.execPath, args: [`scripts/${script}.ts`] })),
]
