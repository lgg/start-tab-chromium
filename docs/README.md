# Start Tab documentation

The [project README](../README.md) is the product overview and installation entry point. This index distinguishes maintained guides from historical records.

## Current guides

| Document | Purpose |
| --- | --- |
| [Deployment](deployment.md) | Build profiles, installation, OAuth and pre-release checks |
| [Release notes](release.md) | Current source version and release requirements |
| [Blocker schedules, access and history](blocker-schedules-access-history.md) | Schedule semantics, scoped access, event retention and privacy |
| [Roadmap](roadmap.md) | Implemented scope, remaining acceptance work and issue tracker |
| [Manual QA](manual-qa.md) | Baseline and targeted regression checklists |
| [Code coverage](code-coverage.md) | Automated test commands, thresholds and limitations |
| [Settings inventory](settings-inventory.md) | Storage, data handling, backup coverage and conflicts |
| [Voice dictation](voice-dictation.md) | Engine setup, destinations, device privacy and acceptance |
| [Watch mode](watch-mode.md) | Local development and build recovery |
| [Windows CI runner](self-hosted-runner.md) | CI events, toolchain, isolation and cleanup |

## Historical records

- [3.0.0 release notes](release-3.0.0.md) and [original deployment guide](deployment-3.0.0.md).
- [July roadmap implementation](roadmap-implementation-2026-07-13.md): original requirements and pre-implementation findings.
- [Early ten-pass audit](../.audit/ten-pass-roadmap-cleanup.md) and dated `audit-*.md` reports: snapshots of the code and findings at the time of each audit. Older file names, commands and risk assessments may no longer describe the current architecture. They are not a backlog or a current QA result.
- [November integration handoff](audit-2026-11-29-integration-handoff.md): targeted regression evidence and outstanding manual checks.

Historical paths remain in place to preserve existing links and regression-test references. Current instructions take precedence over superseded descriptions. Track new work in [GitHub Issues](https://github.com/lgg/start-tab-chromium/issues), not by creating repeated generic audit reports.

When changing product behavior, update the relevant maintained guide and its regression tests in the same PR. Do not mark manual acceptance as passed without recorded browser/profile/build evidence.

