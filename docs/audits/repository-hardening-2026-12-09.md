# Kujo OpenCode dependency hardening

Audit base was `codex/opencode-ability-integration` at `d3d6b2ccb69d53e90ca6b3821c2fc46e171b0370`. Verified code commit is `13620af616bfe52128aa0114508ee6a09152dc5e`. The package integrates Kujo tools into OpenCode. The patch updates the lock and development-host dependencies without changing the plugin or its supported host range.

| ID | Priority | Area | Finding and action | Status |
| --- | --- | --- | --- | --- |
| OC-01 | P1 | Dependency security | The pinned development plugin used cross-spawn 7.0.6 through its utility package. Use the patched release within major version 7. | Fixed |
| OC-02 | P2 | Dependency security | Advance the existing minimatch 11 override to the patched release. | Fixed |
| OC-03 | P1 | Dependency security | Refresh the vulnerable WebSocket lockfile selection within its existing version line. | Fixed |
| OC-04 | P1 | Dependency security | The remaining development-only node-tar 7 advisory requires a compatible upstream update or separately verified major-version migration. | Open |

The normal audit dropped from six affected package entries to one high-severity entry in the development tree. The production-only audit reported zero. This is dependency evidence and does not establish that a vulnerable development path is reachable. Package interfaces, runtime dependencies and tool permissions are preserved.

| Command | Result |
| --- | --- |
| `npm audit --json` | Before: 6 affected package entries. After: 1 high, development-only. |
| `npm audit --omit=dev --json` | After: 0. |
| `npm test` | 261 passed after removing generated files from other isolated checkouts and rerunning a test initially interrupted by low disk space. |
| `git diff --check` | Passed. |
