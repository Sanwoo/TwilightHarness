import type { PlopTypes } from '@turbo/gen'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface TurboPlop extends PlopTypes.NodePlopAPI {
  turbo: { paths: { root: string } }
}

/** Find a development port not already declared by an existing workspace application. */
const findAvailablePort = (apps: string): number => {
  const used = new Set<number>()
  for (const entry of readdirSync(apps, { withFileTypes: true })) {
    const file = join(apps, entry.name, 'package.json')
    if (!entry.isDirectory() || !existsSync(file)) continue
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { scripts?: { dev?: string } }
    const port = manifest.scripts?.dev?.match(/--port\s+(\d+)/)?.[1]
    if (port) used.add(Number(port))
  }
  let port = 5174
  while (used.has(port)) port++
  return port
}

/** Scaffold an independent minimal React app without copying desktop business code or editing root scripts. */
const generator = (plop: TurboPlop): void => {
  const apps = join(plop.turbo?.paths.root ?? process.cwd(), 'apps')
  plop.setActionType('create-react-app', (answers): string => {
    const name: unknown = answers?.name
    if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error('应用名称必须由小写字母、数字和连字符组成')
    const directory = join(apps, name)
    if (existsSync(directory)) throw new Error(`应用 apps/${name} 已存在`)
    const port = findAvailablePort(apps)
    const files: Record<string, string> = {
      'package.json': JSON.stringify(
        {
          name: `@workspace/${name}`,
          version: '0.0.0',
          private: true,
          type: 'module',
          scripts: { dev: `vite --host 127.0.0.1 --port ${port} --strictPort`, build: 'tsc --noEmit && vite build', 'check-types': 'tsc --noEmit', lint: 'eslint . --max-warnings 0' },
          dependencies: { react: 'catalog:', 'react-dom': 'catalog:' },
          devDependencies: {
            '@types/node': 'catalog:',
            '@types/react': 'catalog:',
            '@types/react-dom': 'catalog:',
            '@vitejs/plugin-react': 'catalog:',
            '@workspace/eslint-config': 'workspace:*',
            '@workspace/typescript-config': 'workspace:*',
            typescript: 'catalog:',
            vite: 'catalog:',
          },
        },
        null,
        2,
      ),
      'tsconfig.json': JSON.stringify({ extends: '@workspace/typescript-config/react-app.json', include: ['src', 'vite.config.ts'] }, null, 2),
      'index.html': `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Application</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`,
      'vite.config.ts': `import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({ base: './', plugins: [react()] })`,
      'eslint.config.js': `import { reactConfig } from '@workspace/eslint-config/react'

export default reactConfig`,
      'src/main.tsx': `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)`,
      'src/app.tsx': `import type { ReactElement } from 'react'

export const App = (): ReactElement => (
  <main>
    <h1>Application</h1>
  </main>
)`,
    }
    mkdirSync(join(directory, 'src'), { recursive: true })
    for (const [file, text] of Object.entries(files)) writeFileSync(join(directory, file), `${text}\n`, { flag: 'wx' })
    return `已创建 apps/${name}；运行 pnpm install，再运行 pnpm --filter @workspace/${name} dev（端口 ${port}）。`
  })
  plop.setGenerator('react-app', {
    description: '创建独立的最小 React + Vite 应用',
    prompts: [{ type: 'input', name: 'name', message: '应用名称（小写字母、数字和连字符）：' }],
    actions: [{ type: 'create-react-app' }],
  })
}

export default generator
