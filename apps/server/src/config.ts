export const readConfig = (env: NodeJS.ProcessEnv): { hostname: string; port: number } => {
  const port = Number(env.SERVER_PORT ?? 4318)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid SERVER_PORT')
  return { hostname: env.SERVER_HOST ?? '127.0.0.1', port }
}
