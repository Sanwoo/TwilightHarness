import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

export const sharpVersion: string = parse(readFileSync(new URL('../../../pnpm-workspace.yaml', import.meta.url), 'utf8')).catalog.sharp
export const sharpLibvipsVersion = '1.3.4'
interface PackagedTarget {
  target: string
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
  const speechPackage = `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`
  const imageNativeFile = `node_modules/@img/sharp-${target}/lib/sharp-${target}-${sharpVersion}.node`
  const reflinkTarget = platform === 'win32' ? `${target}-msvc` : target
  return {
    target,
    speechPackage,
    imageNativeFile,
    imagePackages: [['sharp', sharpVersion], [`@img/sharp-${target}`, sharpVersion], ...(platform === 'win32' ? [] : [[`@img/sharp-libvips-${target}`, sharpLibvipsVersion] as [string, string]])],
    nativeExtensions: platform === 'darwin' ? ['dylib'] : platform === 'win32' ? ['dll'] : ['so'],
    allowedAddons: [
      new RegExp(`^node_modules/@koromix/koffi-${target}/[^/]+/koffi\\.node$`),
      new RegExp(`^node_modules/node-pty/prebuilds/${target}/[^/]+\\.node$`),
      new RegExp(`^node_modules/@deepseek-ai/node-addon-system-${target}/[^/]+/[^/]+\\.node$`),
      new RegExp(`^${RegExp.escape(imageNativeFile)}$`),
      new RegExp(`^node_modules/${speechPackage}/sherpa-onnx\\.node$`),
    ],
    runtimeAddons: [
      new RegExp(`^dependencies/office/node_modules/@koromix/koffi-${target}/[^/]+/koffi\\.node$`),
      new RegExp(`^dependencies/pnpm/dist/node_modules/@reflink/reflink-${reflinkTarget}/[^/]+\\.node$`),
    ],
  }
}
