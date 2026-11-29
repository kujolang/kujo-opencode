# Authorization hardening, 2026-11-29

Baseline commit `aac8dcd62a07fcadc19711550a4444b0e5197bad`. This pass used repeated source inspection of the authorization and subprocess boundaries and focused regression checks.

Reviewed catalog input, effect authorization, and subprocess argument construction through the canonical Muzzle parser. The adapter now separates its policy settings from workflow inputs.

A local fixture captures the complete subprocess argument vector and checks that the enforced policy precedes the workflow name and its arguments. The pinned Muzzle revision also completed its safe `hello` workflow with the new argument layout. Verification covered `npm test`, the pinned-source end-to-end suite and native OpenCode host discovery.
