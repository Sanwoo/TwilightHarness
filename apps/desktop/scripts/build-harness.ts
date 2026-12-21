import { build } from 'esbuild'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const sourceRoot = join(desktop, 'src') + sep
const outdir = join(desktop, '.harness')

/** Build the separately launched test harness entry outside dist and packaged product files. */
export const buildDesktopHarness = async (): Promise<void> => {
  await rm(outdir, { recursive: true, force: true })
  await mkdir(outdir, { recursive: true })
  await writeFile(join(outdir, 'package.json'), `${JSON.stringify({ private: true, type: 'module', main: 'main.js' }, null, 2)}\n`)
  await build({
    entryPoints: [join(desktop, 'test/harness/main.ts')],
    outfile: join(outdir, 'main.js'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    packages: 'external',
    plugins: [
      {
        name: 'production-modules',
        setup: (builder): void => {
          builder.onResolve({ filter: /^\./ }, (args) => {
            const source = resolve(args.resolveDir, args.path)
            if (!source.startsWith(sourceRoot)) return
            const target = join(desktop, 'dist', relative(sourceRoot, source)).replace(/\.ts$/u, '.js')
            return { path: relative(outdir, target).split(sep).join('/'), external: true }
          })
        },
      },
    ],
  })
  await build({
    entryPoints: [join(desktop, 'test/harness/preload.ts')],
    outfile: join(outdir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    minify: true,
    keepNames: true,
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildDesktopHarness()
