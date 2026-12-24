import { createRequire } from 'node:module'

const sharpEntry = createRequire(import.meta.url).resolve('sharp')
const sharpPackage = createRequire(sharpEntry)('../package.json') as { version: string; optionalDependencies: Record<string, string> }
export const sharpVersion: string = sharpPackage.version
interface PackagedTarget {
  target: string
  xa11yTarget: string
  ripgrepPackage: string
  ripgrepBinaryFile: string
  speechPackage: string
  imagePackages: [string, string][]
  imageNativeFile: string
  nativeExtensions: string[]
  allowedAddons: RegExp[]
  runtimeAddons: RegExp[]
}
/** Packaging and auditing use the same target names; each still checks the actual staged files. */
export const packagedTarget = (platform: NodeJS.Platform, arch: string): PackagedTarget => {
  const target = `${platform}-${arch}`
  const xa11yTarget = `${target}${platform === 'linux' ? '-gnu' : platform === 'win32' ? '-msvc' : ''}`
  const ripgrepPackage = `@vscode/ripgrep-${target}`
  const speechPackage = `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`
  const imageNativeFile = `node_modules/@img/sharp-${target}/lib/sharp-${target}-${sharpVersion}.node`
  const reflinkTarget = platform === 'win32' ? `${target}-msvc` : target
  const imagePackages: [string, string][] = [
    ['sharp', sharpVersion],
    [`@img/sharp-${target}`, sharpVersion],
  ]
  if (platform !== 'win32') {
    const name = `@img/sharp-libvips-${target}`
    const version = sharpPackage.optionalDependencies[name]
    if (!version) throw new Error(`Sharp has no pinned libvips package for ${target}`)
    imagePackages.push([name, version])
  }
  return {
    target,
    xa11yTarget,
    ripgrepPackage,
    ripgrepBinaryFile: `node_modules/${ripgrepPackage}/bin/${platform === 'win32' ? 'rg.exe' : 'rg'}`,
    speechPackage,
    imageNativeFile,
    imagePackages,
    nativeExtensions: platform === 'darwin' ? ['dylib'] : platform === 'win32' ? ['dll'] : ['so'],
    allowedAddons: [
      new RegExp(`^node_modules/@koromix/koffi-${target}/[^/]+/koffi\\.node$`),
      platform === 'linux'
        ? new RegExp(`^node_modules/@deepseek-ai/node-addon-system-${target}/bin/(?:glibc|musl)/system\\.node$`)
        : new RegExp(`^node_modules/@deepseek-ai/node-addon-system-${target}/[^/]+/[^/]+\\.node$`),
      new RegExp(`^${RegExp.escape(imageNativeFile)}$`),
      new RegExp(`^node_modules/${speechPackage}/sherpa-onnx\\.node$`),
      new RegExp(`^node_modules/@crowecawcaw/xa11y-${xa11yTarget}/[^/]+\\.node$`),
    ],
    runtimeAddons: [
      new RegExp(`^dependencies/office/node_modules/@koromix/koffi-${target}/[^/]+/koffi\\.node$`),
      new RegExp(`^dependencies/pnpm/dist/node_modules/@reflink/reflink-${reflinkTarget}/[^/]+\\.node$`),
    ],
  }
}
