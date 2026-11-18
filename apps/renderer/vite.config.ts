import { fileURLToPath, URL } from 'node:url'

import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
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
