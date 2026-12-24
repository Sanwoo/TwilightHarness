import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { packagedTarget } from '../scripts/packaged-dependencies.ts'
import { packagingPlatform } from '../scripts/packaging-platforms.ts'

test('packaging platform table matches electron-builder artifact and unpacked directories', (): void => {
  assert.equal(packagingPlatform('linux', 'x64').unpackedName('x64'), 'linux-unpacked')
  assert.equal(packagingPlatform('linux', 'x64').installerArch('x64'), 'x86_64')
  assert.equal(packagingPlatform('linux', 'x64').artifactName('1.2.3', 'x64'), 'Twilight-Harness-1.2.3-linux-x86_64-unsigned.AppImage')
  assert.equal(packagingPlatform('linux', 'arm64').unpackedName('arm64'), 'linux-arm64-unpacked')
  assert.equal(packagingPlatform('linux', 'arm64').artifactName('1.2.3', 'arm64'), 'Twilight-Harness-1.2.3-linux-arm64-unsigned.AppImage')
  assert.equal(packagingPlatform('win32', 'x64').unpackedName('x64'), 'win-unpacked')
  assert.equal(packagingPlatform('win32', 'x64').artifactName('1.2.3', 'x64'), 'Twilight-Harness-1.2.3-win-x64-unsigned.exe')
  assert.equal(packagingPlatform('win32', 'arm64').unpackedName('arm64'), 'win-arm64-unpacked')
  assert.equal(packagingPlatform('darwin', 'arm64').unpackedName('arm64'), 'mac-arm64')
  assert.equal(packagingPlatform('darwin', 'arm64').artifactName('1.2.3', 'arm64'), 'Twilight-Harness-1.2.3-mac-arm64-unsigned.dmg')
})

test('packaging platform resources follow the unpacked or app bundle layout', (): void => {
  assert.equal(packagingPlatform('linux', 'x64').resourcesPath('/repo', 'x64'), join('/repo', 'release/linux-unpacked/resources'))
  assert.equal(packagingPlatform('linux', 'arm64').resourcesPath('/repo', 'arm64'), join('/repo', 'release/linux-arm64-unpacked/resources'))
  assert.equal(packagingPlatform('win32', 'x64').resourcesPath('/repo', 'x64'), join('/repo', 'release/win-unpacked/resources'))
  assert.equal(packagingPlatform('darwin', 'arm64').resourcesPath('/repo', 'arm64'), join('/repo', 'release/mac-arm64/Twilight Harness.app/Contents/Resources'))
  assert.throws(() => packagingPlatform('aix', 'ppc64'), /Unsupported installer platform/)
})

test('packaging target keeps the target-specific xa11y native addon name', (): void => {
  for (const [platform, arch, expected] of [
    ['darwin', 'arm64', 'darwin-arm64'],
    ['linux', 'x64', 'linux-x64-gnu'],
    ['win32', 'x64', 'win32-x64-msvc'],
  ] as const) {
    const target = packagedTarget(platform, arch)
    assert.equal(target.xa11yTarget, expected)
    const addon = `node_modules/@crowecawcaw/xa11y-${expected}/xa11y.${expected}.node`
    assert.ok(
      target.allowedAddons.some((pattern) => pattern.test(addon)),
      `missing allowed addon pattern for ${platform}-${arch}`,
    )
  }
})
