import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { checkArchitecture } from '../check-architecture.mjs'

const ts = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('typescript')

const fixture = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'architecture-gate-'))
  const manifests = {
    'apps/desktop/package.json': { name: '@workspace/desktop', dependencies: { '@workspace/shared': 'workspace:*' }, devDependencies: { electron: '1.0.0' } },
    'apps/renderer/package.json': { name: '@workspace/renderer', dependencies: { '@workspace/shared': 'workspace:*', '@workspace/ui': 'workspace:*', react: '1.0.0' }, devDependencies: { '@types/hast': '1.0.0' } },
    'packages/shared/package.json': { name: '@workspace/shared', dependencies: { typebox: '1.0.0' }, exports: { './tasks': './dist/tasks/index.js' } },
    'packages/ui/package.json': { name: '@workspace/ui', dependencies: { react: '1.0.0' }, exports: { './components/*': './src/components/*.tsx' } },
  }
  for (const [path, content] of Object.entries(manifests)) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), JSON.stringify(content))
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const withFixture = (files, run) => {
  const root = fixture(files)
  try {
    return run(checkArchitecture(root, { ts }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const baseFiles = {
  'apps/desktop/src/main.ts': "import { task } from '@workspace/shared/tasks';\nvoid task;\n",
  'apps/renderer/src/app.tsx': "import { Button } from '@workspace/ui/components/button';\nimport type { Element } from 'hast';\nvoid Button;\n",
  'apps/renderer/src/app/clients/desktop-bridge.ts': 'export const bridge = (): unknown => window.harness;\n',
  'packages/shared/src/tasks/index.ts': "import { Type } from 'typebox';\nexport const task = Type.String();\n",
  'packages/ui/src/components/button.tsx': "import { clsx } from 'react';\nexport const Button = (): unknown => clsx;\n",
}

test('architecture gate accepts valid workspace boundaries and public subpath imports', () => {
  withFixture(baseFiles, (result) => {
    assert.deepEqual(result.errors, [])
    assert.equal(result.rootCount, 4)
  })
})

test('architecture gate rejects direct bridge access and Node/Electron imports in renderer', () => {
  withFixture(
    {
      ...baseFiles,
      'apps/renderer/src/app.tsx': "import { Button } from '@workspace/ui/components/button';\nimport 'node:fs';\nimport { ipcRenderer } from 'electron';\nexport const bridge = (): unknown => window.harness;\nvoid Button;\nvoid ipcRenderer;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /only app\/clients\/desktop-bridge\.ts may access window\.harness/.test(error)))
      assert.ok(result.errors.some((error) => /must not import Node\/Electron runtime: node:fs/.test(error)))
      assert.ok(result.errors.some((error) => /must not import Node\/Electron runtime: electron/.test(error)))
    },
  )
})

test('architecture gate rejects root barrels, undeclared dependencies and cross-workspace relative imports', () => {
  withFixture(
    {
      ...baseFiles,
      'packages/shared/src/tasks/index.ts': "import { Type } from 'typebox';\nimport React from 'react';\nexport const task = [Type.String(), React];\n",
      'apps/renderer/src/app.tsx': "import { task } from '@workspace/shared';\nimport { Button } from '../../../../packages/ui/src/components/button';\nvoid task;\nvoid Button;\n",
      'packages/ui/src/components/button.tsx': "import { task } from '@workspace/shared/tasks';\nimport 'node:fs';\nexport const Button = (): unknown => [task, 'fs'];\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /packages\/shared\/src\/tasks\/index\.ts:2 undeclared external dependency react/.test(error)))
      assert.ok(result.errors.some((error) => /workspace import must use a declared public subpath export: @workspace\/shared/.test(error)))
      assert.ok(result.errors.some((error) => /relative import must not cross workspace boundary/.test(error)))
      assert.ok(result.errors.some((error) => /undeclared workspace dependency @workspace\/shared in @workspace\/ui/.test(error)))
      assert.ok(result.errors.some((error) => /ui must not import Node\/Electron runtime: node:fs/.test(error)))
    },
  )
})

test('architecture gate preserves desktop layer direction and runtime cycle detection', () => {
  withFixture(
    {
      ...baseFiles,
      'apps/desktop/src/sessions/session.ts': "import { controller } from '../app/controller.ts';\nexport const session = controller;\n",
      'apps/desktop/src/app/controller.ts': "import { resources } from '../sessions/session.ts';\nexport const controller = resources;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /domain module must not import app\//.test(error)))
      assert.ok(result.errors.some((error) => /runtime dependency cycle:/.test(error)))
    },
  )
})

test('architecture gate resolves NodeNext .js relative imports when detecting shared cycles', () => {
  withFixture(
    {
      ...baseFiles,
      'packages/shared/src/tasks/a.ts': "import { b } from './b.js';\nexport const a = b;\n",
      'packages/shared/src/tasks/b.ts': "import { a } from './a.js';\nexport const b = a;\n",
    },
    (result) => {
      assert.ok(result.errors.some((error) => /runtime dependency cycle:.*tasks\/a\.ts.*tasks\/b\.ts/.test(error)))
    },
  )
})
