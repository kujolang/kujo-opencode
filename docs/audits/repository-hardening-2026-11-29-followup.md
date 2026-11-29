# kujo-opencode security hardening follow-up, November 29, 2026

Audited `codex/opencode-ability-integration` from `2750832edf59dfc5cc441310abeac41ecf62c023` through code commit `ab4b7d1d92dd72b211e4e644dfbb459d95c59651`. The review covered OpenCode source inspection and approved execution, knowledge discovery and snapshots, lifecycle replay, stdio MCP and package provenance.

| Priority | Area | Finding | Evidence | Correction and status |
|---|---|---|---|---|
| P0 | File admission and resource budgets | Source, Knowledge and replay checked filenames in advance, then opened them without a shared nonblocking descriptor identity check. Corpus discovery loaded directory contents before applying its entry budget. | `lib/io.mjs`, `lib/source-tools.mjs`, `lib/source-execution.mjs`, `lib/knowledge.mjs`, `lib/lifecycle-outbox.mjs` | Fixed. Accept only single-link regular descriptors whose identity matches the path. Enforce the existing 2,048-entry Knowledge limit during enumeration and preserve sorting. Receipt, queue, and tool schemas retain their versions. |
| P0 | Loopback transport | Configured plain HTTP service clients inherited the global proxy dispatcher. | `lib/loopback-http.mjs` and the Watchdog read, Gateway and Leash adapters | Fixed. Route configured plain loopback HTTP through the existing direct transport. |

## Coverage

Reviewed relevant trust boundaries, input and path handling, failure and resource bounds, concurrency and retry behavior, public contracts, dependencies, fixture checks, package verification and documentation. Prior reports retain the broader inventory. Cleanup, benchmarking and model-context measurements fell outside this security pass. No other repositories require coordinated changes.

## Verification

Baseline `npm test` passed 257 tests. Candidate `npm test` passed 260 tests. `KUJO_SOURCE_ROOT=<28 exact catalog checkouts> npm run test:e2e` and `npm run test:opencode -- --project <disposable project>` passed. `npm audit --json` reported zero advisories. `git diff --check` passed.
