# Review pagination performance

The approval and evidence views now paginate directly from the escaped input string. The renderer retains only the lines for the current page while building the page array. It keeps the same code point widths, escaping and page boundaries.

Ten alternating samples paginated 660,000 bytes of synthetic ASCII, wide characters, emoji and control characters on Node 26.12.1 and Intel macOS. Against baseline 074936c17da3f3638791b0452503a3c81207370e, the median dropped from 36.31 ms to 29.46 ms, an 18.9% reduction. All 3,383 pages matched exactly. Timing covers page generation before the dialog opens.

All 261 package tests passed. The local end-to-end compatibility suite passed against the exact catalog source pins, and both offline knowledge checks passed with the pinned RAG fixture. OpenCode 2.0.31 discovered the package commands and status RPC in an isolated host check. npm audit reported zero vulnerabilities.
