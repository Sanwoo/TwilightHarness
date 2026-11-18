import { runPackagedAudit } from './packaged-audit.ts'

/** Exercise production admission, the standalone worker and stock PTY from the installed resource layout. */
export const auditPackagedPty = async (resources: string): Promise<void> => {
  const script = `
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const { mkdtemp, realpath, rm } = require('node:fs/promises');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const resources = ${JSON.stringify(resources)};
    const local = createRequire(join(resources, 'app.asar/package.json'));
    const worker = createRequire(join(resources, 'app.asar.unpacked/dist/process-worker.cjs'));
    const manifest = join(resources, 'node_modules/node-pty/package.json');
    assert.equal(local.resolve('node-pty/package.json'), manifest);
    assert.equal(worker.resolve('node-pty/package.json'), manifest);
    assert.equal(process.env.DSH_NODE_PTY_SPAWN_HELPER, undefined);
    const { createProcessHost } = local('./dist/platform/process/process-host.js');
    const { runtimePaths } = local('./dist/platform/primary-runtime/runtime-definition.js');
    const paths = runtimePaths(join(resources, 'primary-runtime'), process.platform);
    const host = createProcessHost({ resolve: async () => paths });
    (async () => {
      const cwd = await realpath(await mkdtemp(join(tmpdir(), 'TwilightHarness-packaged-pty-')));
      try {
        const support = await host.support();
        assert.equal(support.shells.pty, true);
        assert.equal(support.available, true);
        const policy = { mode: 'read-only', workspaceRoot: cwd, additionalWritableRoots: [] };
        const start = (program, output) => host.start({ executable: paths.node, args: ['-e', program], cwd, policy, timeoutMs: 10000, pty: true }, new AbortController().signal, undefined, undefined, output);
        const interactive = await start("const assert=require('node:assert/strict'); assert.equal(process.stdin.isTTY,true); assert.equal(process.stdout.isTTY,true); assert.equal(process.stdout.columns,100); assert.equal(process.stdout.rows,30); assert.equal(process.env.TERM,'xterm-256color'); const rl=require('node:readline').createInterface({input:process.stdin}); rl.once('line',line=>process.stdout.write('ANSWER:'+line+' CWD:'+process.cwd(),()=>process.exit(7)));");
        interactive.input('中文🙂\\n');
        const result = await interactive.result;
        assert.equal(result.exitCode, 7, JSON.stringify(result));
        assert.equal(result.runner, support.runner);
        assert.ok(result.stdout.includes('ANSWER:中文🙂 CWD:' + cwd), JSON.stringify(result));
        const flood = await start("process.stdout.write('x'.repeat(1048576)+'PTY_TAIL')");
        const tail = await flood.result;
        assert.equal(tail.exitCode, 0, JSON.stringify(tail.error));
        assert.equal(tail.truncated, true);
        assert.ok(tail.stdout.endsWith('PTY_TAIL'));
        const ready = Promise.withResolvers();
        let output = '';
        const waiting = await start("const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); console.log('CHILD_PID:'+child.pid); setInterval(()=>{},1000)", chunk => {
          output += chunk.text;
          const match = /CHILD_PID:(\\d+)/.exec(output);
          if (match) ready.resolve(Number(match[1]));
        });
        const descendant = await Promise.race([ready.promise, waiting.result.then(result => { throw new Error('PTY exited before child readiness: ' + JSON.stringify(result)); })]);
        const cancelled = await waiting.cancel('package-audit');
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.cancellationReason, 'package-audit');
        await new Promise(resolve => setTimeout(resolve, 100));
        for (const pid of [cancelled.pid, descendant]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        console.log('PACKAGED_PTY_OK ' + process.platform + '/' + process.arch + ', stock node-pty, sandbox, Unicode, exit, bounded output and tree cancellation');
      } finally {
        await host.close();
        await rm(cwd, { recursive: true, force: true });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `
  await runPackagedAudit(resources, script, /PACKAGED_PTY_OK/, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot })
}
