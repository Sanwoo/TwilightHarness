/**
 * Module: platform/sandbox/sensitive-paths
 * Responsibility: build the built-in read-deny list for credentials, browser profiles and the app Profile directory.
 * Boundary: static path classification only; paths need not exist and srt ignores absent entries.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const homeCredentialPaths = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.config/gcloud',
  '.npmrc',
  '.git-credentials',
  '.netrc',
  '.docker/config.json',
  '.pypirc',
  '.cargo/credentials.toml',
  '.config/gh/hosts.yml',
  '.local/share/keyrings',
  '.password-store',
]

const platformPrivatePaths = (home: string, platform: NodeJS.Platform): string[] => {
  if (platform === 'darwin')
    return [
      'Library/Application Support/Google/Chrome',
      'Library/Application Support/Chromium',
      'Library/Application Support/BraveSoftware/Brave-Browser',
      'Library/Application Support/Microsoft Edge',
      'Library/Application Support/Arc',
      'Library/Application Support/Firefox',
      'Library/Safari',
      'Library/Cookies',
      'Library/Keychains',
    ].map((path) => join(home, path))
  if (platform === 'win32') {
    const env = (name: string): string | undefined => process.env[name]
    const appData = env('APPDATA')
    const localAppData = env('LOCALAPPDATA')
    const roaming = [join(home, 'AppData/Roaming'), ...(appData ? [resolve(appData)] : [])]
    const local = [join(home, 'AppData/Local'), ...(localAppData ? [resolve(localAppData)] : [])]
    return [
      ...roaming.flatMap((root) => [
        join(root, 'Microsoft/Credentials'),
        join(root, 'Microsoft/Protect'),
        join(root, 'Microsoft/Vault'),
        join(root, 'Mozilla/Firefox'),
        join(root, 'npm'),
        join(root, 'npm-cache'),
        join(root, 'gcloud'),
        join(root, 'GitHub CLI/hosts.yml'),
      ]),
      ...local.flatMap((root) => [
        join(root, 'Microsoft/Credentials'),
        join(root, 'Microsoft/Vault'),
        join(root, 'Google/Chrome/User Data'),
        join(root, 'Microsoft/Edge/User Data'),
        join(root, 'BraveSoftware/Brave-Browser/User Data'),
        join(root, 'Mozilla/Firefox'),
        join(root, 'GitHub CLI/hosts.yml'),
      ]),
    ]
  }
  return ['.config/google-chrome', '.config/chromium', '.config/BraveSoftware/Brave-Browser', '.config/microsoft-edge', '.mozilla'].map((path) => join(home, path))
}

/** Return absolute, de-duplicated sensitive read paths; nonexistent entries stay in the list. */
export const sensitiveReadPaths = (profileDirectory: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] => {
  const resolvedHome = resolve(home)
  const paths = [...(profileDirectory.trim() ? [resolve(profileDirectory)] : []), ...homeCredentialPaths.map((path) => join(resolvedHome, path)), ...platformPrivatePaths(resolvedHome, platform)]
  return [...new Set(paths)]
}
