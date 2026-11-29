# kujo-opencode security hardening, November 29, 2026

The `codex/opencode-ability-integration` review starts at `2a994eceebb0e8044fa9a20d25012bd6d1a68398` and ends at code commit `fcc300c2a845a0cd27bf68f4b686513bbc4b075d`. Kujo OpenCode projects canonical Abilities, approvals and evidence into OpenCode 2 and a local stdio MCP fallback.

## Findings

| ID | Priority | Area | Finding | Evidence | Correction | Status |
|---|---|---|---|---|---|---|
| OC-1 | P0 | Watchdog credentials | Legacy telemetry and native lifecycle delivery could apply a host token to a tool or project-selected loopback origin. | `lib/executor.mjs`, `lib/lifecycle-outbox.mjs`, `lib/loopback-http.mjs` | Bind the token to `KUJO_WATCHDOG_TELEMETRY_URL` and connect directly for loopback telemetry. A mismatch holds existing queued work without spending a delivery attempt. | Fixed |
| OC-2 | P0 | Local process environment | Kujo children could inherit service credentials and script-argument overrides. | `lib/process.mjs` and the canonical execution adapters | Preserve explicitly selected module roots and ordinary runtime inputs while excluding transport-owned tokens and argument overrides. | Fixed |
| OC-3 | P0 | JSON results | The Gateway and Watchdog read adapters checked raw bytes before exposing decoded results. | `lib/gateway.mjs`, `lib/watchdog-read.mjs` and their contract tests | Withhold credential echoes after decode as well as on the wire. | Fixed |

## Coverage and compatibility

Reviewed MCP framing, native activation and permissions, effect policy, approvals, project scope, source snapshots, local execution and retention, lifecycle leases and retries, and package provenance. Host approval and saved queue/receipt contracts are unchanged. Authenticated delivery to a custom loopback port requires operator configuration.

The security-only scope covered input and path admission, process and filesystem resource bounds, failure handling, state and concurrency, public contracts, dependencies, tests, CI, and documentation where they intersect these boundaries. Reviewed discovery, schema registration, retries, handoffs and output limits for security effects. General cleanup, performance tuning and token measurements were outside scope. No package version or source pin changed.

## Verification

Baseline `npm ci --ignore-scripts` and `npm test` passed (255 tests) on Node 26.12.1. Baseline E2E using adjacent working checkouts stopped at the checked-in CRUD API byte digest. Final `npm test` passed 257 tests. `KUJO_SOURCE_ROOT=<28 exact catalog checkouts> npm run test:e2e` passed with pinned inputs, including real Watchdog delivery and offline Knowledge. `npm run test:opencode -- --project <isolated configured project>` passed with OpenCode 2.0.31. `npm audit --json` reported zero advisories and `git diff --check` passed.

No model calls were needed for these gates.
