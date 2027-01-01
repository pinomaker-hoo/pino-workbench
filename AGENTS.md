# Pino Workbench

The 2026-11-26 user decision replaces the entire standalone Flutter/Go application
with an Orca API/testing plugin. Earlier Flutter, Fyne, Jira and MCP plans are superseded.
Read README.md and docs/DESIGN_SYSTEM.md before editing.

- Production: plain ES modules, Orca trusted Node worker + isolated HTML panel.
- No runtime npm dependencies, cloud service, telemetry or automatic package installs.
- All network/process/filesystem work belongs in src/, never ui/.
- Use supported Orca host APIs. Minimum version is pinned to the verified public 1.4.274 surface.
- Credentials go through Orca secrets APIs. No plaintext fallback or credentials in shared collections.
- Explicit Run actions alone execute HTTP requests/project tests. Discovery reads source only.
- Keep secrets out of result messages, assertions and test logs. Do not persist run results automatically; on 2027-01-01 the user requested explicit export of a scenario with its run results.
- Never execute a shell command composed from project/test names; spawn fixed executables and argv.
- Support macOS and Windows process-tree termination and path handling.
- UI text is Korean; empty/error/busy states must be real. Escape all user/test output.
- Test discovery is heuristic, actual structured runner output is authoritative.
- Respect Orca's 64 KiB request and 1 MiB answer budgets. Collection revision is a hash, not raw JSON.
  Larger inputs use `payload.put` chunks; exports and discovery are paged. Keep `.pino/collection.json` a single file: it is committed across worktrees.
- Panels send the root they mean. Identical worktree collections share a revision hash, so the hash alone is not a guard.
- Shared secrets require Git's two-way worktree link (`repositoryScope`). Never trust a `.git` file alone.
- Preserve drafts on invalid input. Reject saving over externally modified files.
- npm run check; npm test; npm run test:ui. The latter needs Playwright Chromium.
- UI tests replace only the Orca host boundary; do not claim actual Orca/keychain integration from them.
- On 2026-11-29 the user explicitly authorized the plugin grants. Orca 1.4.281 dev-load, actual panel capture and real worker API/secret/Jest smoke passed. Never claim Windows GUI verification from CI.
- Package with npm run package and load dist/pino-workbench, never the development root containing node_modules.
- Design source of truth: ui/design/tokens.css and components.css. Keep ui/design-system.html using the same components.
