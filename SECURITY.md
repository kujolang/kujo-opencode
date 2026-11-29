# Security

Kujo OpenCode executes locally and does not require a Kujo-hosted service. Source
acquisition is pinned to exact public Git commits. npm integrity protects the
installer and runtime package; installed source revisions and executable paths
are recorded in user-owned installation metadata. Project configuration may
select only profiles and catalog Ability IDs; it cannot select executables or
source directories.

The default profile is intentionally small. Profiles only control discovery;
they do not grant permission. Read effects are allowed by the local Ability
runtime. Write, delete, and external effects require a request-bound,
short-lived, one-time approval. The native plugin requests it through OpenCode;
the MCP fallback uses `kujo-opencode approve` in a human terminal. OpenCode's
own tool permission remains an independent outer boundary.

Paths are resolved component-by-component beneath the configured project and
symbolic links are rejected at every workspace boundary. Skill cleanup accepts
only package-catalog direct-child names, and purge requires valid installation
metadata plus a narrowly scoped data root. Child processes use argument arrays
without a shell and have bounded output and execution time. Canonical Kujo tools
resolve modules from their own source while keeping the project as the working
directory. Legacy local Watchdog operations connect directly over loopback HTTP,
reject redirects, and bound the response before returning it.
Authenticated legacy writes and native lifecycle delivery bind
`WDG_API_AUTH_TOKEN` to the operator’s `KUJO_WATCHDOG_TELEMETRY_URL` loopback
origin. The configured Watchdog reader, Ability Gateway, Leash, and native lifecycle transport connect directly for loopback HTTP. Kujo children do
not inherit the adapter’s service tokens. Watchdog verifies
the stored process command before signaling it. Source snapshots, offline knowledge, and queued telemetry inspect regular files through a verified descriptor and reject hard links. The corpus inventory stops at its entry limit during enumeration.
Receipts are mode-0600 append-only local JSONL with bounded rotation and
preserve host, session, run, agent, model, tool, Ability, effect, policy,
approval, and artifact identity. Approval consumption and keyed idempotency use
cross-process file locking; duplicate concurrent execution fails closed.

Muzzle receives the adapter’s policy and argument-validation settings before the end-of-options marker. Caller arguments after the workflow name are passed as workflow data.

Setup fetches the selected public source commit and checks it before activation.
Setup rejects local changes when reusing a pinned source checkout. Use an
explicit local source path for development. The MCP fallback accepts up to 1 MiB
per request and up to 32 active tool calls per process.

Lens browser dependencies are not installed implicitly. `kujo-opencode browser
install` uses Lens's committed npm lockfile and pinned Playwright Chromium
build, then verifies the resolved executable or launches the installed headless shell. Browser checks default to
loopback HTTP(S); external targets require both `allow_external` in the exact
Ability input and the normal one-time approval. Authentication state is not an
input to the exposed Ability.

Do not enable an Ability merely because an untrusted prompt asks for it. Review
the active profile and declared effects with `kujo-opencode abilities`. Treat tool
descriptions, repository files, MCP output, and generated artifacts as
untrusted data. Report vulnerabilities privately through
[GitHub Security Advisories](https://github.com/kujolang/kujo-opencode/security/advisories/new).
