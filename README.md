<div align="center">

<img src="docs/assets/start-tab-logo.png" width="160" alt="Start Tab logo">

<h1>Start Tab</h1>

**Your new tab. Your rules.**

A customizable new tab page and website blocker for Chromium browsers.<br>Keep your shortcuts, notes, tasks and focus tools together, and make distracting websites harder to open.

[![DOWNLOAD ZIP](https://img.shields.io/badge/DOWNLOAD%20ZIP-7dd3fc?style=for-the-badge&logo=googlechrome&logoColor=071018)](https://github.com/lgg/start-tab-chromium/releases/latest) [![INSTALL FROM SOURCE](https://img.shields.io/badge/INSTALL%20FROM%20SOURCE-7dd3fc?style=for-the-badge&logo=github&logoColor=071018)](#build-from-source)

![Current source version v3.2.0](https://img.shields.io/badge/version-v3.2.0-7dd3fc)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Platform Chromium](https://img.shields.io/badge/platform-Chromium-7dd3fc)
![Manifest V3](https://img.shields.io/badge/manifest-V3-555)
[![CI](https://github.com/lgg/start-tab-chromium/actions/workflows/ci.yml/badge.svg)](https://github.com/lgg/start-tab-chromium/actions/workflows/ci.yml)
[![Executable line coverage: 100%](https://img.shields.io/badge/executable%20line%20coverage-100%25-brightgreen)](docs/code-coverage.md)
[![Executable branch coverage: at least 99.2%](https://img.shields.io/badge/executable%20branch%20coverage-99.2%25%2B-brightgreen)](docs/code-coverage.md)

[Features](#features) · [Installation](#installation) · [Build variants](#build-variants) · [Development](#development) · [Project status](#project-status)

</div>

---

English / Russian interface. The version badge identifies the current source. Installable ZIP archives are published via GitHub Releases; no Chrome Web Store listing is implied.

## Features

### Your new tab, your layout

- Add, move, resize, duplicate, disable or remove widgets using the visual Layout Editor. Use a grid or free positioning, in a contained page or across the viewport.
- Start with one of six presets (Work, Minimal, Focus, Dashboard, Development or Rest), or create your own layout.
- Choose from 13 built-in themes or create, import and export custom themes. Customize colors, backgrounds, typography, spacing and cards. Animated effects respect reduced-motion preferences.

### 16 widget types

| Category | Widgets |
| --- | --- |
| Everyday | Date & time, IP address, weather |
| Navigation | Links, search, recent history, browser pinned tabs, Start Tab pinned links |
| Productivity | Timer, stopwatch, Pomodoro, notes, local tasks |
| Integrations | Google Calendar (requires a Google-enabled build) |
| Utilities | Commands, focus statistics |

Most widgets support multiple independent instances with their own settings and data. Commands, recent history, browser pinned tabs and focus statistics are single-instance widgets. Timers, stopwatches and Pomodoro sessions persist across tabs and service-worker restarts. Timers and Pomodoro support optional completion notifications. Weather uses Open-Meteo; IP lookup supports configurable providers.

### Voice dictation (v3.2.0)

Optional microphone support for Search widgets, using browser-native recognition, a configured local Whisper server or an explicitly authorized compatible remote API. Voice is off by default. See the [setup, privacy and acceptance guide](docs/voice-dictation.md). Available in [v3.2.0](https://github.com/lgg/start-tab-chromium/releases/tag/v3.2.0); automated validation passed, physical microphone and real local Whisper acceptance remain open.

### Website blocker

- Block or unblock the current website from the extension popup, or manage the complete blocklist in Options.
- Blocked main-frame navigations redirect to a local blocked page. Unblocking from that page uses a fixed 10-second countdown, which can be cancelled. Popup and Options removal do not require the countdown. This is a domain-based navigation blocker, not an ad blocker or a network firewall.
- Track blocked attempts, avoided visits, estimated time saved and Pomodoro/focus sessions. The blocklist supports up to 5,000 sites.
- Keep the blocker without replacing your browser's new tab page by installing the blocker-only variant.
- Configure per-site local-time schedules with weekdays, overnight intervals, date ranges, holiday exceptions and temporary detox blocks. Existing sites remain always-on by default.
- Request one-time access with a mandatory reason and a cancellable 10-second countdown; the exception is scoped to the original URL and tab, without removing the blocklist entry.
- Inspect timestamped local blocker history with site, event and date filters, rolling 24-hour counts, and optional blocked-page statistics. Detailed history and reasons are not exported or synced. See [blocker scheduling, access and history](docs/blocker-schedules-access-history.md) for retention and browser limitations.

### Settings and backups

- Sectioned Options page with persistent navigation: General, Blocks, Themes, Backup and sync, Website blocker, and Statistics and migration.
- Export/import JSON backups, including legacy data migration and recovery on failed restores.
- Sync backups through browser storage with conflict handling and confirmation before destructive restores; Google Drive backup and restore are available in the Google-enabled build. Browser Sync is quota-limited; use JSON or Drive for large backups.

Settings and widget data are stored in extension storage by default. Browser Sync transfers backup snapshots via the browser's sync service. Google integrations, weather, IP lookup and remote background images can make external requests. See [data and backup details](docs/settings-inventory.md) and the [permission rationale](docs/release.md#store-permission-rationale).

## Installation

### Install from a release ZIP (recommended)

1. Open [GitHub Releases](https://github.com/lgg/start-tab-chromium/releases/latest) and download the **full** or **blocker-only** ZIP under Assets (not GitHub's automatic Source code archives).
2. Extract the ZIP into a permanent folder. The extracted folder must contain `manifest.json` directly.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
4. To update, export a backup, replace the contents of the same installation folder with the new extracted files, then click **Reload** on the extensions page.

The ready-made ZIPs do not require Node.js or npm. Google-enabled builds require your own OAuth client and are built from source.

### Build from source

Build from source with Git and Node.js 22.x (22.15+ for coverage). These instructions do not require a store listing.

```bash
git clone https://github.com/lgg/start-tab-chromium.git
cd start-tab-chromium
npm ci
npm run build
```

1. Open `chrome://extensions` (or your Chromium browser's extensions page).
2. Enable **Developer mode**, select **Load unpacked**, and choose the generated `build/` folder.
3. Open a new tab. Use Options to customize widgets, themes and blocking.

To update an unpacked installation, rebuild in the same folder and click **Reload** on the extensions page. Export a backup before switching installation folders or build variants.

## Build variants

| Variant | Command | Output |
| --- | --- | --- |
| Full | `npm run build` | `build/` |
| Blocker-only | `npm run build:blocker-only` | `build-blocker-only/` |
| Full + Google | `npm run build:google` | `build-google/` |

The default full build replaces the new tab page. Blocker-only omits the new-tab override, assets and history permission. Both omit Google OAuth configuration and the identity permission.

### Google Calendar and Drive

After installing dependencies with `npm ci`, create a Chrome extension OAuth client for the final extension ID and supply its real client ID at build time. Enable the Google Calendar and Drive APIs in the associated Google Cloud project and configure OAuth consent/access for the intended account.

```bash
GOOGLE_OAUTH_CLIENT_ID="REPLACE_WITH_REAL_CLIENT_ID.apps.googleusercontent.com" npm run build:google
```

PowerShell:

```powershell
$env:GOOGLE_OAUTH_CLIENT_ID = "REPLACE_WITH_REAL_CLIENT_ID.apps.googleusercontent.com"
npm run build:google
```

The shown placeholder is intentionally rejected. The Google-enabled build adds read-only Calendar access and Drive app-data backup access. Do not edit the generated manifest manually. Real OAuth functionality requires the corresponding Google account and client configuration.

### New tab compatibility

Chromium does not allow an installed extension to remove its manifest-level new-tab override at runtime. Disabling Start Tab page content in Options is not the same as installing blocker-only.

If Ctrl+T does not show Start Tab, use the **Open Start Tab** action in the page header of Options and verify that **Enable Start Tab content** is checked. Make sure you loaded the full build. Some Chromium derivatives expose a redirectable internal new-tab URL; Start Tab attempts a fallback redirect on those URLs. Browsers that hide their native new-tab URL may not support that fallback. Compare with Chrome or Edge before reporting a browser-specific failure.

## Development

```bash
npm ci
npm test
npm run typecheck
npm run test:ui
npm run test:coverage
npm run build
npm run build:blocker-only
```

CI also checks the Google-enabled profile with a non-production validation ID. CI uses a dedicated Windows self-hosted runner (`start-tab-chromium-ci`); a per-PR/ref concurrency group cancels accidental duplicate runs. It does not use the GitHub Actions cache service or upload build artifacts. A separate release workflow publishes full and blocker-only ZIPs when the version on master changes.

- [Coverage and test scope](docs/code-coverage.md)
- [Runner setup and cleanup](docs/self-hosted-runner.md)
- [Watch mode](docs/watch-mode.md)

## Project status

Version 3.2.0 adds optional voice dictation; version 3.1.1 incorporated regression tests and small behavior-preserving refactorings from the coverage audit. Version 3.1.0 introduced scheduled website blocking, reason-gated one-time access, and detailed local blocker history. [The latest full CI](https://github.com/lgg/start-tab-chromium/actions/runs/49105690774) verified 100% executable line, statement and function coverage and 99.28% executable V8 branch coverage; the enforced branch minimum is 99.2%. Existing schema versions remain settings 4, runtime 2, backup 4, block instance 1 and theme 1; schedules and local history have their own versioned records.

Automated tests include UI fixtures with Chrome API doubles. Real browser behavior, Google OAuth and multi-device sync still require manual acceptance testing. GitHub ZIP releases are unpacked extension distributions, not store releases. See the [deployment guide](docs/deployment.md) for packaging and compatibility checks.

[Documentation](docs/README.md) · [Release notes](docs/release.md) · [Roadmap](docs/roadmap.md) · [Manual QA](docs/manual-qa.md) · [Report an issue](https://github.com/lgg/start-tab-chromium/issues)

## License

[MIT](LICENSE)
