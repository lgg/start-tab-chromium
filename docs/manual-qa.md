# Manual acceptance and regression testing

Use this plan for the current source version listed in the [README](../README.md). Automated CI is not a substitute for a real browser run. The checklist below is a test plan, not a report of passed tests.

## Before testing

Build the intended variant using the [deployment guide](deployment.md). Use disposable Chromium profiles and test data; never use the only copy of a production profile for restore, reset, clock or fault-injection tests. Run source-file and filesystem failure simulations only in an isolated checkout; use a disposable VM for system-clock changes.

Record the exact commit, extension manifest version, browser/version, OS, build variant, date, tester, result (pass/fail/not run), and evidence. For unavailable OAuth accounts, devices or vendor browser features, record not run rather than pass.

## Required suites

1. [Baseline functional checklist](manual-qa-3.0.0.md) — all product features and earlier regressions.
2. Targeted post-baseline suites below.
3. [November integration handoff](audit-2026-11-29-integration-handoff.md) — combined backup/runtime regressions, real browser and provider acceptance.

| Suite | Focus |
| --- | --- |
| [Round 39](manual-qa-round39.md) | Clock and layout-editor concurrency |
| [Round 40](manual-qa-round40.md) | Options concurrency |
| [Round 41](manual-qa-round41.md) | Navigation and asynchronous races |
| [Round 42](manual-qa-round42.md) | Onboarding across tabs |
| [Round 43](manual-qa-round43.md) | Static asset watch |
| [Round 44](manual-qa-round44.md) | Exact static output replacement |
| [Round 45](manual-qa-round45.md) | Failed rebuild invalidation |
| [Round 46](manual-qa-round46.md) | Automatic watch recovery |
| [Round 47](manual-qa-round47.md) | Finalization and static-tree safety |
| [Round 48](manual-qa-round48.md) | Static finalization races |
| [Round 49](manual-qa-round49.md) | Guarded bundle/source finalization |
| [Round 50](manual-qa-round50.md) | Localization and cleanup |
| [Round 51](manual-qa-round51.md) | Native new tab |
| [Round 52](manual-qa-round52.md) | Remote backup concurrency |

Treat the later behavior as authoritative where older test cases overlap. In particular, a pending native-tab action is single-flight on each page, and destructive Smart Sync restores require confirmation. Use a real OAuth client/account only for real integration checks; the CI validation ID tests package structure only.

## Evidence and sign-off

Use one row per scenario/browser/build combination:

| Scenario | Commit / browser / OS / variant | Result | Evidence or blocker |
| --- | --- | --- | --- |
| Example (not executed) | — | Not run | — |

Track outstanding acceptance and evidence in [Issue #316](https://github.com/lgg/start-tab-chromium/issues/316). Record confirmed defects in the [issue tracker](https://github.com/lgg/start-tab-chromium/issues) with reproducible steps and relevant console output. Do not publish credentials, backup contents or other private data. Recheck corrected failures on the final release candidate.

## 3.1.0 blocker acceptance (full and blocker-only)

- Set weekday and overnight schedules, overlapping parent/child sites, explicit exceptions and a temporary end time; verify transitions, sleep/resume, browser restart and local clock/time-zone changes.
- Confirm legacy always-on sites, JSON backup/restore and Browser Sync preserve schedule configuration.
- Check mandatory reason, countdown/cancel, one-time access, reload/redirect, stale tabs, expiry and incognito isolation; confirm the original blocklist remains unchanged.
- Check local event filters, rolling 24-hour boundaries, independent clear, retention, and optional blocked-page statistics. Confirm reasons are absent from exported and synced data.
- Record real Chromium results separately from automated fixtures; see [blocker limitations](blocker-schedules-access-history.md).

## Voice dictation (v3.2.0 published)

Execute the [voice dictation acceptance checks](voice-dictation.md#architecture-and-verification) with a real Chromium full build and a local Whisper server on an unused loopback port. Record actual behavior and distinguish mock checks from real microphone/transcription evidence. Include disabled/blocker-only parity and optional permission revocation; do not mark acceptance based on the isolated fixtures alone.
