# Third-party notices

Twilight distributes unmodified runtime dependencies from the pnpm lockfile, including top-level and nested copies (for example `@anthropic-ai/sandbox-runtime`'s nested `zod` 3.25.76):

- `agent-desktop` (Apache-2.0, vercel-labs/agent-desktop) — macOS accessibility CLI and bundled native helpers.
- `@crowecawcaw/xa11y` (MIT) — native input simulator used for pointer drag fallback.
- `@earendil-works/pi-codemode` and `quickjs-wasi` (MIT) — QuickJS WASM code-mode sandbox.
- `@anthropic-ai/sandbox-runtime` (Apache-2.0) — OS sandbox runtime (Seatbelt, bubblewrap, srt-win), bundled vendor binaries (`srt-win.exe`, `apply-seccomp`, `srt-proxy-agent.jar`) and transitive npm dependencies (`zod`, `commander`, `node-forge`, `@pondwader/socks5-server`). Pinned versions, SHA-256 digests, embedded third-party components, copyright attributions and license texts are in the packaged companion file `SRT-VENDOR-NOTICES.md`.
- `temporal-polyfill` / `@js-temporal/polyfill` (MIT / ISC), `croner` (MIT), `@tanstack/react-virtual` (MIT).

Complete license texts for npm packages are shipped in each package's `LICENSE` file inside `node_modules` and npm dependency metadata is checked with `pnpm licenses list` / `pnpm check:licenses`.

## Sandbox-runtime vendor binaries

- `SRT-VENDOR-NOTICES.md` is generated from `apps/desktop/scripts/srt-vendor-manifest.json` by `apps/desktop/scripts/srt-vendor-notices.ts` and packaged next to this notice. It is the single source of truth for pinned versions, tarball integrity, all package file digests, the five vendor binary digests and executable requirements, embedded and build-time components, copyright attributions, license texts and static-linking source/relinking information. This file intentionally does not duplicate those manifest-pinned facts.
- `audit-package.ts` verifies the lockfile tarball integrity, the complete installed and staged `@anthropic-ai/sandbox-runtime` package trees, the packaged runtime files and vendor binaries against those fixed digests, and requires the packaged `SRT-VENDOR-NOTICES.md` to match the generated document.
- `vendor/java-proxy-agent/srt-proxy-agent.jar` contains only Apache-2.0 `srt` classes; no third-party classes are embedded.
- Release SBOMs are extended with the same pinned vendor file hashes, components and scope metadata by `apps/desktop/scripts/srt-vendor-sbom.ts` and verified by its `--check` mode.
