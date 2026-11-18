import { runPackagedAudit } from './packaged-audit.ts'
import { join } from 'node:path'
import { packagedTarget } from './packaged-target.ts'

/** Exercise the shipped resolver and search implementation without a system ripgrep or development dependencies. */
export const auditPackagedSearch = async (resources: string): Promise<void> => {
  const binary = join(resources, 'app.asar.unpacked', packagedTarget(process.platform, process.arch).ripgrepBinaryFile)
  const script = `
    const assert = require('node:assert/strict');
    const { execFileSync } = require('node:child_process');
    const { mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
    const { createRequire } = require('node:module');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const local = createRequire(${JSON.stringify(join(resources, 'app.asar/package.json'))});
    const { searchWorkspace } = local('./dist/resources/workspace/workspace-search.js');
    const { resolveSearchBinary } = local('./dist/resources/workspace/workspace-search-process.js');
    (async () => {
      const binary = await resolveSearchBinary();
      assert.equal(binary, ${JSON.stringify(binary)});
      assert.match(execFileSync(binary, ['--version'], { encoding: 'utf8' }), /^ripgrep 15\\.0\\.0\\b/);
      const cwd = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-search 中文-')));
      try {
        await writeFile(join(cwd, '.hidden.ts'), 'hidden needle\\n');
        await writeFile(join(cwd, 'visible.ts'), 'first\\nvisible needle\\n');
        await writeFile(join(cwd, 'large.ts'), Array.from({ length: 2000 }, (_, i) => 'needle ' + i + ' ' + 'x'.repeat(80)).join('\\n'));
        const target = path => ({ id: path, grantId: 'package-audit', path, displayPath: path });
        const guard = value => assert.ok(value.path === cwd || value.path.startsWith(cwd + require('node:path').sep));
        const search = (name, input) => searchWorkspace(name, input, cwd, target(cwd), target, guard, new AbortController().signal);
        const files = await search('glob', { pattern: '*.ts' });
        assert.deepEqual(files.files.map(file => file.path).sort(), ['.hidden.ts', 'large.ts', 'visible.ts']);
        const result = await search('grep', { pattern: 'needle', include: '*.ts' });
        assert.equal(result.total, 2002);
        assert.equal(result.matches.length, 2002);
        assert.equal(result.matches.filter(match => match.path === 'large.ts').length, 2000);
        assert.ok(result.matches.some(match => match.path === 'visible.ts' && match.line === 2));
        assert.equal((await search('grep', { pattern: 'absent-pattern' })).total, 0);
        console.log('PACKAGED_SEARCH_OK ripgrep 1.18.0, ' + process.platform + '/' + process.arch + ', bundled executable, Unicode paths, glob, full grep and empty results');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `
  await runPackagedAudit(resources, script, /PACKAGED_SEARCH_OK/, { SystemRoot: process.env.SystemRoot })
}
