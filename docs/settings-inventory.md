# Storage and settings inventory

This document classifies persisted data for settings schema 4, runtime schema 2, backup schema 4, block instance/theme schema 1 and focus statistics schema 1. Browser Sync and Google Drive columns indicate inclusion in the backup payload, not live synchronization or a guarantee that a large snapshot fits the provider's quota. See [backup source](../src/lib/backup.ts) for the exact allowlist.

| Storage key / domain | Scope | Runtime | Full backup | Browser Sync | Google Drive | User UI | Validation / migration |
|---|---|---:|---:|---:|---:|---:|---|
| `startPageSettings.startTab.enabled` | Global | No | Yes | Yes | Yes | General Options | Boolean default and schema migration |
| `startPageSettings.settingsButton` | Global | No | Yes | Yes | Yes | General Options | Enum validation |
| `startPageSettings.focusStats` | Global defaults | No | Yes | Yes | Yes | General Options | Numeric min/max validation |
| `startPageSettings.layout.mode` | Global layout | No | Yes | Yes | Yes | Options and inline editor | Grid/free enum migration |
| `startPageSettings.layout.zone` | Global layout | No | Yes | Yes | Yes | Options and inline editor | Contained/full enum migration |
| `startPageSettings.layout.columns` | Global layout | No | Yes | Yes | Yes | General Options | Integer clamp |
| `startPageSettings.layout.rowHeight` | Global layout | No | Yes | Yes | Yes | General Options | Numeric clamp |
| `startPageSettings.layout.gap` | Global layout | No | Yes | Yes | Yes | General Options | Numeric clamp |
| `startPageSettings.layout.containedMaxWidth` | Global layout | No | Yes | Yes | Yes | General Options | Numeric clamp |
| `startPageSettings.layout.showBlockTitles` | Global layout | No | Yes | Yes | Yes | General Options | Boolean default |
| `startPageSettings.layout.profile` | Global layout | No | Yes | Yes | Yes | Preset selector | Known preset/custom normalization |
| `startPageSettings.layout.blocks[]` identity, enabled, zone, order | Per instance | No | Yes | Yes | Yes | Palette, inline editor, Options | Stable unique IDs, singleton constraints, version migration |
| `layout.blocks[].column/row/width/height` | Per instance grid geometry | No | Yes | Yes | Yes | Inline editor | Coordinate and minimum-size normalization |
| `layout.blocks[].free` | Per instance free geometry | No | Yes | Yes | Yes | Inline editor | Finite non-negative values and minimum sizes |
| Date & Time config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Mode, date/time patterns, IANA timezone, locale, font-size validation |
| IP endpoint | Per instance | No | Yes | Yes | Yes | Shared instance editor | HTTP(S) URL validation |
| Links and Start Tab Pinned grid config and items | Per instance | No | Yes | Yes | Yes | Shared instance editor | Rows, columns, paging direction, font family/size, icon size, title and URL validation |
| Search config and providers | Per instance | No | Yes | Yes | Yes | Shared instance editor | Unique IDs, title, HTTP(S) template containing `{query}` |
| Timer config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Duration and notification validation |
| Stopwatch config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Discriminated empty config |
| Pomodoro config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Work/break duration and flags |
| Note config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Placeholder and delete-confirmation flag |
| Local Tasks config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Placeholder and display flags |
| Google Calendar config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Calendar ID, label, filter, result limit |
| Weather config | Per instance | No | Yes | Yes | Yes | Shared instance editor | Latitude, longitude, forecast/geocoding endpoints, city, provider/display enum |
| Commands, Browser Pinned Tabs, Focus Statistics config | Singleton instance | No | Yes | Yes | Yes | Palette and instance controls | Type-only configuration |
| Recent History limit | Singleton instance | No | Yes | Yes | Yes | Shared instance editor | Integer clamp |
| `startPageSettings.themes.selectedThemeId` | Global | No | Yes | Yes | Yes | Themes Options | Must resolve to built-in or custom theme |
| `startPageSettings.themes.customThemes[]` | Per custom theme | No | Yes | Yes | Yes | Theme editor/import/export | Versioned theme and background-tile validation |
| `startPageRuntimeState.clocks` | Per clock instance | Yes | Yes | Yes | Yes | Clock controls | Runtime schema migration, timestamp normalization, completion tokens |
| `startPageRuntimeState.notes` | Per Note instance | Yes | Yes | Yes | Yes | Note block | String length normalization |
| `startPageRuntimeState.tasks` | Per Local Tasks instance | Yes | Yes | Yes | Yes | Task block | Task ID/title/timestamp normalization |
| `startPageRuntimeState.linkPages` | Per link instance | Yes | Yes | Yes | Yes | Pager controls | Non-negative integer normalization |
| `blockedSites` | Global blocker | Operational | Yes | Yes | Yes | Popup and Options | Host normalization and duplicate removal |
| `lastBlockedUrls` | Per host navigation recovery | Operational | Yes | Yes | Yes | Internal blocked-page flow | URL/host normalization |
| `focusStats` | Global statistics | Runtime aggregate | Yes | Yes | Yes | Statistics section | Versioned counters and timestamp normalization |
| `localeOverride` | Global | No | Yes | Yes | Yes | General Options and popup | `en`, `ru`, or automatic (null in backup) |
| `startPageOnboarding` | Global UI state | No | Yes | Yes | Yes | Onboarding actions | Boolean `onboarded` normalization |
| `startTabSyncMeta`, remote chunks | Remote sync transport | Internal | No | Stored by sync | No | Sync status/actions only | Checksum, chunk-count, revision and version validation |
| `startTabLocalSyncMeta`, `startTabDeviceId` | Local sync metadata | Internal | No | Local sync logic | No | Sync status/actions only | Baseline and device identity |
| `startTabDataRevision` | Internal conflict marker | Internal | No | Local sync logic | No | Hidden | Finite timestamp normalization |
| `startTabPreImportBackup` | Internal recovery | Internal | No recursive backup | No | No | Recovery action | Full backup validation before restore |
| `startPageMigrationReport` | Internal diagnostic | Internal | No | No | No | Statistics/migration section | Typed issue normalization |

## Deliberately hidden technical values

The following are not exposed as editable fields because changing them manually could corrupt persistence or security behavior:

- Schema and runtime version numbers.
- Generated instance and theme IDs.
- Sync device, snapshot, checksum, and chunk metadata.
- Alarm names and clock completion tokens.
- Pre-import recovery payload.
- Migration report internals.
- Built-in theme definitions.
- OAuth access tokens managed by `chrome.identity`.

## Revision and conflict behavior

Settings and instance runtime writes update the local data-revision marker. Browser Sync also compares a canonical content checksum, so a changed snapshot is detected even when two exports have different transport timestamps. Restore allocates fresh local revisions for settings, runtime, blocks, themes and tasks to invalidate stale edits, preserves the incoming remote revision floor where applicable, and records the sync baseline. The semantic checksum excludes generated revision stamps. Destructive Smart Sync restores ask for confirmation and revalidate the local/remote snapshot before applying. Declared complete v4 backups with missing or malformed required collections are rejected before mutation; legacy bundles and local corruption recovery use bounded normalization.

## Data handling

The full backup can contain saved notes, tasks, links, settings, blocked domains, last blocked URLs and focus statistics. Treat JSON exports and remote snapshots as private data. Browser Sync and Google Drive move the snapshot only through their respective services when the backup/sync actions are used. The Google-enabled build uses Calendar read-only and Drive app-data scopes; the normal build does not authorize these integrations. Recent history and browser pinned tabs are read from the browser for their widgets, not exported as history or tab lists. The backup can still contain explicitly saved links and last blocked URLs. Weather geocoding sends the configured city, weather forecasts send coordinates, and IP lookup and remote background image requests expose ordinary network request information to their configured providers. Search submits the entered query to the selected search provider. External service behavior is governed by those providers.

## Backup exclusions

Transient UI state, open dialogs, pointer-drag sessions, DOM state, intervals, event listeners and generated build artifacts are not backed up. Native-tab bypass/diagnostic markers, per-tab navigation recovery and generated DNR rules/alarms are operational state rather than backup payload fields.

## Supported collection limits

- 5,000 blocked sites; 1,000 block instances; 1,000 custom themes.
- 10,000 local tasks per instance, 500 characters per task title, and 200,000 characters per note.
- See [platform limits](../src/lib/platform-limits.ts) for the authoritative values. Provider quotas can be lower than these local limits.

## Voice dictation (development)

Optional global voice preferences and Search-instance overrides use Start Page settings. Local keys prefixed `startTabVoiceDevice:` and `startTabVoiceAutoSend` are excluded from backup/sync. Audio, intermediate and final transcripts are not persisted by the feature. See [voice dictation](voice-dictation.md).
