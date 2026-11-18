import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@/styles/globals.css'

import { AppRouter } from '@/app/router'
import { PluginProvider } from './plugins/plugin-runtime.tsx'
import { applyTheme } from './app/theme.ts'

applyTheme(window.harness?.initialTheme ?? 'system')

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('Root element not found')
}

createRoot(rootElement).render(
  <StrictMode>
    <PluginProvider>
      <AppRouter />
    </PluginProvider>
  </StrictMode>,
)
