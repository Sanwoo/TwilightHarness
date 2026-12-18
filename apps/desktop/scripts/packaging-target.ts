import { join } from 'node:path'

export interface PackagingPlatform {
  readonly configKey: 'mac' | 'win' | 'linux'
  readonly installerExtension: 'dmg' | 'exe' | 'AppImage'
  unpackedName: (arch: string) => string
  installerArch: (arch: string) => string
  resourcesPath: (root: string, arch: string) => string
  artifactName: (version: string, arch: string) => string
}

const artifact = (platform: PackagingPlatform, version: string, arch: string): string =>
  `Twilight-Harness-${version}-${platform.configKey}-${platform.installerArch(arch)}-unsigned.${platform.installerExtension}`

/** One platform table drives unpacked paths, AppImage arch names and installer names across packaging and audit. */
const packagingPlatforms: Partial<Record<NodeJS.Platform, PackagingPlatform>> = {
  darwin: {
    configKey: 'mac',
    installerExtension: 'dmg',
    unpackedName: (arch) => `mac${arch === 'arm64' ? '-arm64' : ''}`,
    installerArch: (arch) => arch,
    resourcesPath: (root, arch) => join(root, `release/${`mac${arch === 'arm64' ? '-arm64' : ''}`}/Twilight Harness.app/Contents/Resources`),
    artifactName: (version, arch) => artifact(packagingPlatforms.darwin!, version, arch),
  },
  win32: {
    configKey: 'win',
    installerExtension: 'exe',
    unpackedName: (arch) => `win${arch === 'arm64' ? '-arm64' : ''}-unpacked`,
    installerArch: (arch) => arch,
    resourcesPath: (root, arch) => join(root, `release/${`win${arch === 'arm64' ? '-arm64' : ''}`}-unpacked/resources`),
    artifactName: (version, arch) => artifact(packagingPlatforms.win32!, version, arch),
  },
  linux: {
    configKey: 'linux',
    installerExtension: 'AppImage',
    unpackedName: (arch) => `linux${arch === 'x64' ? '' : `-${arch}`}-unpacked`,
    installerArch: (arch) => (arch === 'x64' ? 'x86_64' : arch === 'ia32' ? 'i386' : arch),
    resourcesPath: (root, arch) => join(root, `release/${`linux${arch === 'x64' ? '' : `-${arch}`}`}-unpacked/resources`),
    artifactName: (version, arch) => artifact(packagingPlatforms.linux!, version, arch),
  },
}

export const packagingPlatform = (platform: NodeJS.Platform, arch: string): PackagingPlatform => {
  const entry = packagingPlatforms[platform]
  if (!entry) throw new Error(`Unsupported installer platform: ${platform}/${arch}`)
  return entry
}
