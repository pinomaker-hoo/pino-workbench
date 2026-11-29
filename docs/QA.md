# Verification — 2026-11-29

Environment: macOS arm64, Node 18.19, actual local HTTP server, Jest 29.7.0, Vitest 2.1.9,
installed Go, Chromium. No company services or user credentials accessed.

| Case        | Behavior / expected outcome                                                                 | Verification                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| API-01      | Login capture → Bearer request → JSON/status checks, mask secrets                           | Actual HTTP integration + UI                                                                                                        |
| API-02      | Failed assertions stop; explicit continue executes next step                                | Actual HTTP integration                                                                                                             |
| API-03      | Missing variables/captures fail; redirect is not followed                                   | Actual HTTP integration                                                                                                             |
| API-04      | Cancel, timeout, oversized response                                                         | Actual HTTP integration + UI cancellation                                                                                           |
| STORE-01    | Save/reload, external-write conflict, corrupt file preserved, symlink escape denied         | Filesystem integration                                                                                                              |
| SECRET-01   | Environment secret stays out of collection/export/results                                   | Worker + UI, Orca secrets boundary mocked                                                                                           |
| UI-01       | Malformed JSON blocks save and preserves draft                                              | Chromium                                                                                                                            |
| UI-02       | Scenario edit, chained run, response/validation display, export                             | Chromium, Orca save dialog mocked                                                                                                   |
| TEST-01     | Real Jest and Vitest pass/fail/skip, exact selected execution, suite initialization failure | Actual runners                                                                                                                      |
| TEST-02     | Go subtests, selected subtest, live events, compilation failure                             | Actual Go runner                                                                                                                    |
| TEST-03     | Discover → all → failing detail → rerun failed → selected pass                              | Chromium + actual Jest                                                                                                              |
| TEST-04     | Failure expected/actual, source snippet, code-open request                                  | Chromium; Orca editor mocked                                                                                                        |
| TEST-05     | Filter empty state                                                                          | Chromium                                                                                                                            |
| PROCESS-01  | Cancel and timeout end spawned process                                                      | Process integration                                                                                                                 |
| UI-03       | 1180/720/480/360px no horizontal page overflow; light/dark captures                         | Chromium + screenshot inspection                                                                                                    |
| HOST-01     | Manifest against official v1.4.274 JSON Schema, source syntax                               | Local validation                                                                                                                    |
| HOST-02     | Real Orca panel load, install permissions and OS keychain                                   | **Blocked:** Orca 1.4.281 installed; auto-approval rejected trusted worker/secrets/workspace grants, awaiting explicit user consent |
| PLATFORM-01 | Windows real UI, cancellation, keychain and runners                                         | **Not run locally:** Windows CI configured                                                                                          |

Commands: `npm run check`, `npm test`, `npm run test:ui`. UI captures are under ignored `artifacts/`.
The JSON Schema is vendored from stablyai/orca tag v1.4.274 (MIT). Schema validation is not the same
as installing and running the plugin in Orca. On 2026-11-29, actual Orca 1.4.281 `plugin validate` and `plugin inspect` also passed on the clean `dist/pino-workbench` package. The development root must not be loaded with node_modules present.

Final local result: official JSON Schema + syntax passed; 13 integration tests passed;
Chromium workflow suite passed at 1180/720/480/360px, including environment switching
and secret isolation. The Orca host and Windows limitations above remain.

Design system 1.0: actual generated alpha PNG loads, light/dark semantic token pairs meet
4.5:1 text contrast, keyboard tabs and demo buttons work, and gallery fits 360px.
The gallery and app share tokens/components; screenshots were visually inspected.
