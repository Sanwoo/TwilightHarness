// electron-builder strips `.exe` from node_modules on non-Windows targets, which would drop the
// pinned Windows sandbox executables from macOS/Linux packages required by package auditing.
export const onNodeModuleFile = (filePath: string): boolean => /[\\/]node_modules[\\/]@anthropic-ai[\\/]sandbox-runtime[\\/]vendor[\\/]srt-win[\\/](?:x64|arm64)[\\/]srt-win\.exe$/u.test(filePath)
