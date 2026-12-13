# Code coverage

Run `npm ci`, then `npm run test:coverage` (Node 22.15+).
The coverage command uses pinned c8 10.1.3 via npm exec, without modifying
the extension dependencies or lockfile. It needs npm registry access on
first use or when the isolated npm cache is cold. CI executes it on the dedicated Windows runner.

The existing runtime fixture suites are discovered from npm test and run
in separate processes against individually transpiled TypeScript modules
with inline source maps. Build and tooling fixtures keep their original runners.
Static regex checks and builds are not counted as runtime execution.

c8 includes all production .ts and .js files under src, including unimported files.
The report is checked for missing files and printed per file to the job log
and GitHub Actions job summary. Reports and raw coverage are held in a
unique temporary directory and deleted after the run, without uploading
artifacts. No production OAuth credentials are required.

V8 branch/function counts for never-loaded files are synthetic rather than
a complete static inventory of their functions/branches; treat these
percentages as a baseline, not a proof of behavioral completeness.
Real browser E2E, browser-specific APIs, CSS and HTML are not measured.
CI enforces measured regression floors of 95% for lines, statements and functions, and 85% for V8 branches. The separate executable branch regression floor is 99.2%. The raw floor remains 85% so the original all-source report and its denominator stay unchanged. The exact unexecuted branch ranges are printed in the job log. Type-only modules have no executable JavaScript; their synthetic c8 zero is not a missing behavior test.

The UI and worker integration suite (runner originally introduced in round 55) exercises rendered UI with pinned jsdom 26.1.0 and
Chrome API doubles: editors, widgets, page entrypoints and worker dispatch.
It runs in separate Node processes and participates in the same coverage
measurement. Run independently with `npm run test:ui`. The browser DOM
emulator is not a replacement for real Chromium E2E acceptance.

The DOM suites now include failure and recovery paths for Browser Sync, blocklist and DNR transactions, popup and blocked-page lifecycles, provider responses, Options, widget persistence and asynchronous races. A successful commit is tested separately from a successful refresh; failed operations must preserve committed data and user drafts.

## Executable coverage gate

The README line badge refers specifically to executable line coverage; the branch badge is the CI-enforced executable branch minimum, not a claim of exact 100% branches. The complete raw c8 report is preserved, including type-only modules; the supplementary executable denominator removes only modules syntactically proven to contain type declarations and type-only imports/exports. CI requires exact 100% executable line, statement and function counts (not a rounded percentage) and retains the existing raw c8 regression floors. Branch coverage is separately reported and is not implied by the line-coverage badge. Browser E2E, CSS, HTML and production browser APIs remain outside this metric. No executable files are excluded and no ignore annotations are used to attain the badge. The coverage runner rejects c8, V8 and Istanbul ignore directives in production source before collecting coverage. The UI runner checks that every standalone `*-fixtures.mjs` suite is registered exactly once, so a newly added fixture cannot silently be omitted.


## Branch audit

The 100% executable line/statement/function gate is independent of branch
coverage. The V8 branch inventory is engine-derived; it can change when a
function is called with different input even without adding source branches.
Use the exact measured counts from CI rather than treating a raw source
range as a promise of independently reachable behavior.

The December 2 branch audit exercises real UI actions and simulated browser
API boundaries: expired schedules, concurrent DNR grants and reserved-rule
capacity, private-context restores/history, editor retries, stale gate
queries and notification failures. It does not force impossible conditions
by replacing production validators or mutating built-in constants.

Keep defensive checks where they protect invariants across future changes:
- normalized settings must contain entities acknowledged by the save
  transaction; missing-entity checks are deliberate fail-closed assertions;
- normalized runtime contains a clock/task/link entry for each compatible
  block, and running countdowns carry a valid token and phase; fallback
  values remain defensive against future schema or caller changes;
- a complete backup's record shapes have already passed outer validation
  before the required-field helper, and normalized URLs belong to configured
  blocked sites;
- an async request can reach its guard through browser event delivery;
  some same-stack checks (pending leases, disposed callbacks, generation
  checks) are intentionally redundant under today's callers;
- V8 may report a synthetic finally/exception branch in a response reader,
  even when both successful reads and rejecting/cancelled reads are tested.

The exact residual ranges are retained in every CI log. Do not ignore these
ranges, lower the denominator or publish a 100% branch badge unless the
measured branch numerator equals its denominator.


### Residual range inventory (CI run 46788703513)

Baseline: 6,854 / 6,909 executable V8 branches (99.20%), 100% executable
lines, statements and functions. The following inventory covers all 55
zero-hit ranges reported by that run. Line numbers refer to commit
`87570e7`; ranges may move in subsequent changes.

**R** = reachable at an input, external API or lifecycle boundary;
**D** = defensive invariant under the current validated/serialized callers,
not a reason to delete the check;
**V** = V8 coverage representation / same-stack guard whose independent
reachability is not established by the current harness.
A classification is not a claim that the line is excluded from coverage.

| Source (under src/) | Lines | Class | Rationale / regression |
|---|---|---|---|
| blocked/blocked.ts | 182 | D | Countdown tick verifies page generation and selects finishAccess only with a ticket; retain the final boundary guard. |
| lib/backup.ts | 327 | D | All present record containers pass assertBackupPayload before requireFields; missing fields are rejected by the outer required-field check. |
| lib/blocker-schedule.ts | 119 (2 ranges) | D/V | DST search uses minute-aligned modern transition endpoints; at >1 minute the midpoint must advance. Retain checks for unusual historical offsets. Modern one-hour and half-hour jumps have independent scan fixtures. |
| lib/blocklist.ts | 155 | D | A nonempty expected URL map is derived from the same raw normalized record before comparison; invalid raw containers normalize empty. |
| lib/blocklist.ts | 418 | R | Malformed legacy redirect URL hostname can throw during ownership parsing; preserve foreign rule. |
| lib/chrome-sync.ts | 129 | D | Canonical backup filters return URLs to configured blocked sites; the preceding nonempty-blocklist check returns first. |
| lib/google-integration.ts | 97 | V | finally releaseLock is exercised by successful and failed/cancelled streaming reads; the engine's residual synthetic range is not a missing production line. |
| lib/start-page-runtime.ts | 201 | D | Legacy-type lookup is only called for a block present in the same settings array. |
| lib/start-page-runtime.ts | 899, 1021 | D | Mutation begins with normalizeRuntimeState, which creates a clock for every configured clock block. |
| lib/start-page-runtime.ts | 1035, 1074 | D | Running normalized Pomodoro has a phase; running countdown with a target has a valid completion token. |
| lib/start-page-settings.ts | 198 | D | Both migration and mutation stamp a strictly increasing positive revision before persistence. |
| lib/start-page-settings.ts | 410, 446, 483, 660, 711, 742, 798 | D | Validated ID/type, capacity, uniqueness and canonical normalization preserve saved entities; assertions detect future invariant violations. |
| lib/start-page-theme-validation.ts | 40, 52 | D | The first built-in theme has an effect; invalid URL with a different fallback kind returns earlier. Keep fallback for future default changes. |
| lib/tab-navigation-change.ts | 40 | D | The initial call is same-stack; subsequent call follows an explicit current-token check with no intervening await before invocation. |
| newtab/block-renderers-integrations.ts | 150, 154 | D | fetchWeather validates the selected view before successful cache insertion. Renderer guards protect against inconsistent future data. |
| newtab/block-renderers-runtime.ts | 70, 72 | D | requestCompletion is called synchronously after disposed and canComplete checks; the lease is acquired before another await. |
| newtab/block-renderers-runtime.ts | 92 | D | The initial render fills the clock entry, and refreshClock projects against the context's own settings. The fallback keeps the last rendered state for future caller changes. |
| newtab/block-renderers-runtime.ts | 426 | R | Connected obsolete task controls or pending lease must not mutate the new view; test real mounted handoff. |
| newtab/layout-editor.ts | 487 | D | Pointer cleanup detaches listeners and clears ownership; finish verifies that the session still owns the callback. |
| newtab/newtab-gate.js | 51, 353, 406 | R/V | Pagehide before initialization and during browser queries already tested; same-stack entry guards and promise-delivery gaps remain. |
| newtab/newtab.ts | 150 | R | Old onboarding click after disposal must not enter action runner. |
| newtab/newtab.ts | 350, 359, 366 | D | Focus can change via browser DOM focus handling; current renderer runs synchronously, without a focus-transferring cleanup callback. Text inputs with valid selection offsets expose selection direction; null is a defensive DOM fallback. |
| newtab/newtab.ts | 449 | R | Preset refresh can observe a newly disabled start page without a gate event. |
| newtab/newtab.ts | 619 | D | Pagehide listener is once-only; disposal is idempotent by design. |
| newtab/widget-network.ts | 31 | V | finally releases reader lock on success and failures; source line already covered. |
| newtab/widget-request-cache.ts | 26 | D | Eviction runs only at size >= max(1, maxEntries); nonempty Map yields a key. |
| options/blocker-tools.ts | 27 | R | Active temporary schedule label and next transition; test future expiry. |
| options/options.ts | 259, 841 | D | Pending guard and tryStart execute synchronously; render has reentrancy protection against future synchronous callbacks. |
| options/options.ts | 322 | R | Cancel replacement without storage error; localized modal message and preserved drafts. |
| options/options.ts | 863 | R/V | Obsolete statistics rejection after newer generation already tested in residual-page-races-fixtures; retain guard. |
| popup/popup.ts | 123, 137 | D | Render is reached under startup/action serialization, and controls remain disabled until committed refresh. Retain generation and pending checks. |
| service-worker.ts | 329, 349, 355, 362, 374 | D | Validated runtime target plus normalization creates matching task/link/clock maps before/after mutation. |
| service-worker.ts | 416 | D | Normalized Pomodoro always has a phase, even for imported legacy clocks. |

No coverage exclusions or changed measurement rules are introduced by this
audit. Revisit R entries if a later production path or browser harness
allows a new meaningful reproduction; do not manufacture violations of D
invariants by mutating production constants or replacing validators.


### Verified follow-up

CI run [46790121415](https://github.com/lgg/start-tab-chromium/actions/runs/46790121415)
passed all 110 checks. It measured 14,682 / 14,682 executable lines and
statements, 1,004 / 1,004 executable functions, and 6,869 / 6,918
executable branches (99.29%). Six additional residual ranges from the
55-range baseline are now covered: malformed foreign rule hostname,
connected stale task controls, expired page action, disabled preset
refresh, active schedule label, and cancelled modal persistence.

The 99.2%+ README badge describes a conservative CI-enforced minimum,
not a rounded current percentage. The exact branch inventory, counts and
remaining ranges are still printed in every CI report. All previously
reported executable ranges remain in the denominator. The next revision
also verifies a stale rejected DOM render (as distinct from a stale
storage read handled by Promise.allSettled) and uses the platform-native
VM filename for the existing gate-disposal fixture.

Do not turn defensive invariants into fabricated coverage. An absent
runtime entry, invalid saved-entity result, impossible cache eviction
key, or same-stack token race should be revisited when an actual caller
or supported runtime can produce it; otherwise retain the check.

Final audit CI [46791130874](https://github.com/lgg/start-tab-chromium/actions/runs/46791130874) passed all 110 steps, including the new branch regression gate: 6,872 / 6,919 executable branches (99.32%), with all 14,682 executable lines/statements and 1,004 functions covered. The 47 remaining zero-hit ranges remain in the denominator. This verified source is included in the 3.1.1 patch release.

## v3.2.0 verification — 2026-12-13

[CI 49105690774](https://github.com/lgg/start-tab-chromium/actions/runs/49105690774) passed 110/110 steps: 15,725/15,725 executable lines and statements, 1,119/1,119 functions and 7,652/7,707 branches (99.28%). The gates remain unchanged. Voice provider, lifecycle, destination, privacy and UI fixtures are included. Typecheck and all three build profiles passed. [Release packaging](https://github.com/lgg/start-tab-chromium/actions/runs/49106091804) verified the two distributed ZIPs. Real microphone and Whisper acceptance remain open in [Issue #316](https://github.com/lgg/start-tab-chromium/issues/316).
