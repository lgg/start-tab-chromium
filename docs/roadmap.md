# Roadmap and project status

The current source version is recorded in the [project README](../README.md). The original instance-based dashboard roadmap was implemented in 3.0.0; maintenance and regression hardening followed. See [release notes](release.md) and the [original implementation checklist](roadmap-implementation-2026-07-13.md).

## Implemented

- Website blocker, delayed unblock, per-site schedules and temporary blocks, reason-gated one-time access, detailed local history and focus statistics (3.1.0).
- Instance-based dashboard with 16 widget types, six presets and grid/free layout editing.
- Built-in/custom themes and backgrounds, per-instance settings and independent persisted runtime.
- Versioned JSON backups, Browser Sync and optional Google Calendar/Drive.
- English/Russian localization, full and blocker-only variants, and a Google-enabled full build.
- Automated runtime, UI/worker, build and regression coverage.
- Optional voice dictation in v3.2.0: native Web Speech, local Whisper server, compatible remote transcription, widget overrides and explicit Search/ChatGPT/clipboard destinations. See [voice dictation](voice-dictation.md).

## Remaining acceptance work

These are verification tasks, not missing product features or claims of completed tests. Track all remaining live acceptance in [Issue #316](https://github.com/lgg/start-tab-chromium/issues/316), using the maintained manual QA plan; avoid duplicate generic acceptance issues.

- Actual dictation in the installed v3.2.0 extension: microphone, real local Whisper, destination actions, cancellation and permission revocation.
- Real Chromium acceptance across intended browser versions, profiles and build variants, including native new-tab and vendor Split View behavior.
- Production Google OAuth, Calendar/Drive and real multi-device Browser Sync.
- Interactive accessibility, pointer/keyboard, zoom and high-DPI checks.
- GitHub ZIP packaging is automated; store review remains a separate future step.

Use the [manual QA plan](manual-qa.md) to record the results. The [coverage guide](code-coverage.md) explains the automated regression floors and branch-coverage improvement target.

## Future changes

The [issue tracker](https://github.com/lgg/start-tab-chromium/issues) is the source of truth for new features, confirmed defects and prioritized work. A dated audit report does not by itself constitute an open issue. Do not reopen completed roadmap items or imply that all browsers or real integrations are certified by automated tests.
