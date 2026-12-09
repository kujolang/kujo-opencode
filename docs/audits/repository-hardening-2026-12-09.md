# Kujo OpenCode dependency hardening

Audit base was `codex/opencode-ability-integration` at `d3d6b2ccb69d53e90ca6b3821c2fc46e171b0370`. Verified code commit is `13620af616bfe52128aa0114508ee6a09152dc5e`. The package integrates Kujo tools into OpenCode. The patch updates the lock and development-host dependencies without changing the plugin or its supported host range.

| ID | Priority | Area | Finding and action | Status |
| --- | --- | --- | --- | --- |
| OC-01 | P1 | Dependency security | The pinned development plugin used cross-spawn 7.0.6 through its utility package. Use the patched release within major version 7. | Fixed |
| OC-02 | P2 | Dependency security | Advance the existing minimatch 11 override to the patched release. | Fixed |
| OC-03 | P1 | Dependency security | Refresh the vulnerable WebSocket lockfile selection within its existing version line. | Fixed |
| OC-04 | P1 | Dependency security | The unused OpenCode development SDK brought in node-tar. Remove the SDK, its type-only annotation, and the overrides for its dependency tree. | Fixed |

The normal audit dropped from six affected package entries to one high-severity entry in the development tree. The production-only audit reported zero. This is dependency evidence and does not establish that a vulnerable development path is reachable. Package interfaces, runtime dependencies and tool permissions are preserved.

| Command | Result |
| --- | --- |
| `npm audit --json` | Before: 6 affected package entries. After: 1 high, development-only. |
| `npm audit --omit=dev --json` | After: 0. |
| `npm test` | 261 passed after removing generated files from other isolated checkouts and rerunning a test initially interrupted by low disk space. |
| `git diff --check` | Passed. |

The OC-04 follow-up on `38b7ff0` confirmed that the SDK's only source reference was a JSDoc annotation and that no build or test required it. The adapter still exports the same plugin ID and setup function. A clean `npm ci --ignore-scripts` removed node-tar from the resolved tree, and `npm audit --audit-level=low` reported zero vulnerabilities.
