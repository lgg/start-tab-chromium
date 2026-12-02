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
CI enforces measured regression floors of 95% for lines, statements and functions, and 85% for V8 branches. The improvement target for branches is 90% or more. The exact unexecuted branch ranges are printed in the job log. Type-only modules have no executable JavaScript; their synthetic c8 zero is not a missing behavior test.

The UI and worker integration suite (runner originally introduced in round 55) exercises rendered UI with pinned jsdom 26.1.0 and
Chrome API doubles: editors, widgets, page entrypoints and worker dispatch.
It runs in separate Node processes and participates in the same coverage
measurement. Run independently with `npm run test:ui`. The browser DOM
emulator is not a replacement for real Chromium E2E acceptance.

The DOM suites now include failure and recovery paths for Browser Sync, blocklist and DNR transactions, popup and blocked-page lifecycles, provider responses, Options, widget persistence and asynchronous races. A successful commit is tested separately from a successful refresh; failed operations must preserve committed data and user drafts.

## Executable coverage gate

The README badge refers specifically to executable line coverage. The complete raw c8 report is preserved, including type-only modules; the supplementary executable denominator removes only modules syntactically proven to contain type declarations and type-only imports/exports. CI requires exact 100% executable line, statement and function counts (not a rounded percentage) and retains the existing raw c8 regression floors. Branch coverage is separately reported and is not implied by the line-coverage badge. Browser E2E, CSS, HTML and production browser APIs remain outside this metric. No executable files are excluded and no ignore annotations are used to attain the badge.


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
