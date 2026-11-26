# Repository hardening, November 26, 2026

`kujolang/kujo-opencode`, public default branch `codex/opencode-ability-integration`. Audited from `818f70a9bdbfe753dac38d3feeda5bf208ebc1c4` through code commit `5a88b08`. The adapter exposes Kujo's canonical tools, approval and receipt contracts through OpenCode 2 and a local stdio MCP server. It uses Kujo 1.8.1 and 28 pinned companion sources.

## Findings and changes

| Priority | Finding and correction |
|---|---|
| P0 | Canonical tools launched from a project could resolve its modules before the installed tool's modules. The launcher now isolates imports and clears inherited module roots while preserving the project's working directory for inputs and outputs. It supervises child processes before spawn, on cancellation, on time limits and at the combined output cap. |
| P0 | Legacy Watchdog read and telemetry adapters consumed full response bodies and used the global fetch transport. They now connect directly to loopback, reject redirects, limit response bodies to 256 KiB, propagate cancellation, and withhold echoed credentials. |
| P0 | Configuration and receipt readers could open special files, and receipt tails could return an incomplete line at the byte limit. Reads now verify same-descriptor regular files and keep complete line boundaries and UTF-8. Metadata writes use an exclusive staged file and atomic rename. |
| P1 | The MCP fallback could allocate repeatedly for fragmented input and accumulate outstanding calls and output. It now decodes at most 1 MiB per frame, skips the rest of oversized frames, limits concurrent calls to 32, and observes stdout backpressure. EOF drains accepted calls. A failed output pipe cancels them. |
| P1 | The setup CLI accepted unrecognized flags and treated values such as `--force=false` as enabled flags. The parser rejects unknown options and values attached to switches before writing files. Inline values retain any embedded equals signs. |
| P1 | Setup fetched repository histories before checking out pinned source revisions and accepted a locally modified checkout with the expected HEAD. Setup now fetches the requested revision first, verifies it before activation, preserves changes by rejecting dirty reuse, and retains a fallback for servers that require advertised history. |
| P1 | The OpenCode development SDK brought in vulnerable globbing libraries. The lock now uses `glob@14.0.6` and `minimatch@11.0.9`. The production dependency graph is unchanged. CI leaves checkout credentials outside Git config. [Glob advisory](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) · [Minimatch advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) |

## Coverage

- Reviewed the host plugin, MCP transport, catalog and profile resolution, canonical executor, project activation and recovery, source acquisition, release checks and published package surface. The canonical generated Ability runtime and provenance checks remain authoritative.
- Bounded use is enforced at the request, child, HTTP, metadata and receipt interfaces. Receipt pagination, native management, approvals, idempotency and project scoping retain their public schemas. The package stores structured outcomes with bounded text previews. The audit did not measure model tokens.
- Reviewed approval matching, independent host permissions, path confinement, local service and credential boundaries, process cleanup, directory rollback and install recovery. The existing verified publication procedure remains manual.
- The bundled native and MCP entry points, source inventories, host fixtures, packaging scripts and previously retained acceptance material still serve published contracts. The package dry run excludes development tests. Optional model-backed acceptance and rendered TUI work were outside the changed paths.

## Verification

- Baseline `npm ci --ignore-scripts` and `npm test` passed all 247 tests on Node 22.23.4. Five added checks failed when run against the baseline. The added special-file check ran only on the candidate to avoid opening a blocking FIFO. After the fixes, `npm test` passed all 255 tests on Node 22.23.4, 24.22.1 and 26.12.1.
- `npm run test:e2e` passed against 28 exact source archives with the packaged Kujo 1.8.1, locked Playwright Chromium Headless Shell 149, and loopback fixtures. The suite covered framed requests, approvals and receipts, restart, concurrent access, retained Dispatch decisions, browser execution and offline knowledge. `npm run test:native` and `npm run test:opencode -- --project PROJECT` passed with a disposable project and OpenCode 2.0.31. No model calls were made.
- `npm run test:fresh` installed the packed candidate from an empty consumer, verified 28 exact pinned sources, and upgraded 0.1.0 to 0.2.1 while retaining the older project and receipts. It exercised both runtime versions, 10 MCP tools, the browser install and a loopback check, and canonical starter, RunLedger and offline knowledge operations.
- `npm audit --json` reported zero advisories after a clean install, down from 24 moderate dependency entries caused by two advisory ranges in the development graph. `npm pack --dry-run --json` reported 91 entries and approximately 192 KB. `git diff --check` passed.
- Nineteen warmed samples on Intel macOS with Node 22.23.4 and a 5,000-line Unicode receipt fixture returned identical output digests. Reading the newest 20 receipts improved from a 1.385 ms median to 0.759 ms. Reading the 2 MiB evidence window containing 2,175 complete receipts improved from 46.010 ms to 19.821 ms.

No release was published as part of this pass.
