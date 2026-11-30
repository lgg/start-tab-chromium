# Post-coverage audit — 2026-11-29

This is the regression handoff for PRs #294–#305. It supplements [the current manual QA plan](manual-qa.md); it is not a claim that manual browser testing has passed.

## Automated regression scope

| PR | Risk addressed | Verification |
|---|---|---|
| #294 | Smart Browser Sync destructive restore | Confirmation and revision guard fixtures |
| #295 | Invalid native bypass acknowledgement | Expired and invalid consumption timestamps |
| #296 | Calendar time parsing | UTC list response, compact offsets, all-day dates |
| #297 | Malformed localization entries | Catalog and gate fixtures |
| #298 | Reused theme revision | Clock rollback and same-ID recreation |
| #299 | Reused task revision | Toggle, deletion, recreation under frozen/backward time |
| #300 | Redirecting browser settings | Exact new-tab allowlist and negative URL matrix |
| #301 | Truncated complete backup | Reject before changing storage, rules or alarms |
| #302 | Stale note draft after block replacement | Worker revision check, retained draft and confirmation |
| #303 | Native tab request stuck after clock rollback | Bounded monotonic timeout |
| #304 | Blank notification messages | Invalid catalog and native fallback fixtures |

PR #305 adds an integration fixture that exercises a real backup export/import and worker message router together: reject a damaged complete snapshot without changing storage/rules/alarms; restore a valid identical snapshot; reject old note and task commands; accept fresh commands.

## Manual checks (not yet run)

Use disposable profiles and test data, not the only copy of a production profile. Record browser/version, OS, build variant, commit SHA, result and console evidence.

- [ ] Chrome, Edge, Brave and other intended Chromium variants: open native new tab; visit browser settings related to new tabs; verify settings pages remain untouched and split-view picker behavior is unchanged.
- [ ] Full and blocker-only builds: verify the blocker continues to work, with no custom new-tab interception in blocker-only mode.
- [ ] Export a full backup containing notes, tasks, links and custom themes. Remove a required nested task field from a copy of the JSON. Import must fail; original data, alarms and rules must remain unchanged.
- [ ] Open two new-tab pages. Keep a draft in one page, restore an identical backup in the other, and verify the stale edit does not silently commit. Retry only after explicit confirmation or discard the draft.
- [ ] On two pages, toggle a task twice; try to delete from the stale view. Verify the newer task is retained and the UI refreshes.
- [ ] On two options pages, edit/delete/recreate a custom theme; try saving a stale edit. Verify the newer theme is not overwritten.
- [ ] Browser Sync: use two disposable profiles/devices. Cancel a proposed destructive restore, then explicitly accept it. Verify the local recovery backup and both views.
- [ ] Calendar: with a real authorized Google account, test timed events across time zones/DST and all-day events. Confirm no shifted calendar date.
- [ ] English, Russian and automatic language: timer and Pomodoro notifications remain readable; switch language during a pending notification.
- [ ] Native-tab timeout: on a disposable VM only, simulate a backwards clock adjustment while opening a native tab. Confirm the pending operation terminates and unrelated tabs are not removed.

## Evidence boundary

Individual PR CI success is not proof of final combined master CI. Run full CI against the final integrated release candidate; record its exact commit and result. The 3.0.1 version/documentation PR #306 passed full CI ([run 46342306597](https://github.com/lgg/start-tab-chromium/actions/runs/46342306597)) with the combined regression fixture present. This is automated evidence for that tested PR revision, not proof of interactive acceptance. Record production-source coverage separately from type-only declarations. Real browser, OAuth, cross-device and OS-clock checks remain manual; synthetic fixtures are not substitutes.
