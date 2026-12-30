import { fileURLToPath, URL } from 'node:url'

import babel from '@rolldown/plugin-babel'
import type { Logger } from 'babel-plugin-react-compiler'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const shadcnComponentsPath = /[/\\]packages[/\\]ui[/\\]src[/\\]components[/\\]/

/** Match shadcn upstream components on POSIX and Windows paths. */
export const isShadcnComponentPath = (filename: string): boolean => shadcnComponentsPath.test(filename)

/** Keep shadcn upstream components untouched while compiling renderer and shared non-shadcn source. */
export const compilerExclude = [/[/\\]node_modules[/\\]/, /^\0rolldown\/runtime\.js$/, shadcnComponentsPath]

/** Report React Compiler errors in compiled source; shadcn components are excluded from compilation and filtered defensively. */
export const compilerLogger: Logger = {
  logEvent(filename, event) {
    if (event.kind !== 'CompileError' || !filename || isShadcnComponentPath(filename)) return
    const line = event.fnLoc?.start.line ?? '?'
    const reason = event.detail?.reason ?? 'compile error'
    console.warn(`[react-compiler] ${filename}:${line} ${reason}`)
  },
}

export default defineConfig({
  base: './',
  plugins: [react(), babel({ presets: [reactCompilerPreset({ logger: compilerLogger })], exclude: compilerExclude }), tailwindcss()],
  build: {
    manifest: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'markdown-vendor',
              test: /\/node_modules\/(?:micromark(?:-[^/]+)?|mdast-util-[^/]+|hast-util-(?!to-jsx-runtime)[^/]+|unist-util-[^/]+|remark-(?:parse|gfm|math|rehype)|unified|vfile(?:-[^/]+)?)\//,
            },
          ],
        },
      },
    },
    /** Keep bundled math fonts on the existing self-only CSP path, including fonts below Vite's inline threshold. */
    assetsInlineLimit: (filePath: string): false | undefined => (/\.(woff2?|ttf|otf)$/i.test(filePath) ? false : undefined),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
