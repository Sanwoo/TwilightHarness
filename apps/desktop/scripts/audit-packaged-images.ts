import { sharpVersion } from './packaged-target.ts'
import assert from 'node:assert/strict'
import { execa } from 'execa'
import { join } from 'node:path'

/** Exercise the installed native module and production normalizer with the packaged Electron. */
export const auditPackagedImages = async (resources: string): Promise<void> => {
  const executable = process.platform === 'darwin' ? join(resources, '../MacOS/Twilight Harness') : join(resources, '..', process.platform === 'win32' ? 'Twilight Harness.exe' : 'twilight-harness')
  const script = `
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const local = createRequire(${JSON.stringify(join(resources, 'app.asar/package.json'))});
    const { normalizeChatImage } = local('./dist/resources/attachments/chat-image.js');
    assert.ok(!Object.keys(require.cache).some(path => /[\\\\/]sharp[\\\\/](?:dist|lib)[\\\\/]/.test(path)), 'sharp initialized at startup');
    const sharp = local('sharp');
    assert.equal(sharp.versions.sharp, '${sharpVersion}');
    assert.equal(process.arch, '${process.arch}');
    (async () => {
      const source = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: { r: 20, g: 70, b: 160, alpha: 0.5 } } }).withMetadata({ orientation: 6 }).png().toBuffer();
      const result = await normalizeChatImage(source, 'image/png');
      const facts = await sharp(result.data).metadata();
      await sharp(result.data).raw().toBuffer();
      assert.equal(result.mediaType, 'image/webp');
      assert.ok(result.height > result.width && result.width * result.height <= 2048 * 2048);
      assert.equal(facts.width, result.width); assert.equal(facts.height, result.height);
      assert.equal(facts.hasAlpha, true); assert.equal(facts.depth, 'uchar'); assert.equal(facts.space, 'srgb');
      assert.equal(facts.orientation, undefined); assert.equal(facts.hasProfile, false);
      console.log('PACKAGED_IMAGES_OK sharp ${sharpVersion}, ' + process.platform + '/' + process.arch + ', EXIF, alpha, decode and normalization');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `
  const { stdout, stderr } = await execa(executable, ['-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SHARP_IGNORE_GLOBAL_LIBVIPS: '1' },
    timeout: 60000,
  })
  assert.match(stdout, /PACKAGED_IMAGES_OK/)
  if (stderr.trim()) console.error(stderr.trim())
  console.log(stdout.trim())
}
