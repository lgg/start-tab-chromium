# Website blocker: schedules, one-time access and history

Applies to full and blocker-only builds.

## Schedules
Existing sites remain always-on unless a schedule is explicitly saved. In Options → Website blocker, select a site's schedule. Add one or more weekly intervals (select Monday–Friday for workdays), optional inclusive start/end dates, explicit exception dates, or an exact temporary-block expiry. Empty intervals mean all day. Intervals are ORed, start-inclusive/end-exclusive. Overnight intervals belong to their starting date; exception dates override the actual calendar day. An expired temporary block remains configured but inactive and can be edited or removed.

Schedules use the device's current local time zone, including DST. Dynamic redirect rules are reconciled on edits, startup, worker restart and scheduled alarms. Chromium may delay alarms while sleeping or under load; rules can remain stale until the worker wakes. The next transition display is calculated in local time. No holiday data is fetched externally.

Schedules are versioned independently and included in JSON backup and the existing explicit browser/Drive backup workflows. Older backups without schedules restore always-on blocking. Invalid schedule imports are rejected; malformed local entries fall back to always-on.

## One-time access
On a genuine top-level blocked page, enter a nonempty reason (1–500 characters), choose Access once, and wait ten seconds. Cancellation invalidates the ticket. The worker checks document identity and elapsed monotonic time and grants an exact HTTP(S) URL exception limited to the requesting tab, without removing the blocklist entry or schedule. Reasons are local-only. Incognito access grants are disabled.

The exception uses a high-priority DNR session allow rule, removed when the main-frame request is dispatched, on a different navigation, completion, error, tab removal, expiration (30 seconds), or worker recovery. Redirect destinations are not covered unless they independently pass the existing blocklist. Extremely long destinations and unsupported regexes are refused. Worker restart invalidates pending countdowns and revokes recoverable session rules.

**Chromium limitation:** Manifest V3 DNR rules do not provide an atomic single-request counter. The asynchronous removal narrows the exception to the exact URL and tab and revokes it as early as the browser allows, but cannot provide a formal guarantee against two simultaneous matching requests before removal or stale rules before a suspended worker wakes. This must be verified with real Chromium navigation tests; the feature is not a security boundary.

## Detailed event history
Options displays local events with site, event type, source, timestamp and (only for a one-time grant) the supplied reason. Additions/removals are successful blocklist state changes; attempted visits are matching main-frame navigation events. Avoided visits follow the existing aggregate deduplication interval and are an estimate, not proof the user abandoned a visit. Access events represent a granted exception, not successful page delivery. Existing aggregate counters/time-saved estimates remain independent of the detailed retention window.

Enable the optional per-site summary on the blocked page in Options. It shows rolling counts only, never reasons or the detailed log. The preference is local-only.

Filter by exact domain, local date/time range (start inclusive, end exclusive), and event type; counts are available by site, day and site/day, plus the rolling 24-hour window. The displayed coverage start marks the retained history boundary. No historical events are fabricated from aggregate statistics. Duplicate navigation event IDs are suppressed in the retained log.

The history is limited to 30 days or 10,000 events, whichever is reached first, and can be cleared independently. Daily/startup cleanup and writes prune expired records. History and reasons are excluded from JSON exports and both sync mechanisms; backup restore leaves the existing local history in place and records successful blocklist differences. History does not store destination URLs or query strings; the pre-existing last-blocked-URL feature has its own backup policy. No detailed history is recorded from the split incognito worker.

## Verification
The build-output validator checks the worker, interstitial, Options controls, permissions and EN/RU strings in all three profiles. A dedicated worker fixture exercises schedule mutation, overlapping domains, reason validation, grant consumption and local statistics together.
`npm run test:ui` includes schedule boundaries, overnight and date exceptions, invalid data, retention, filtering, scoped access, cancellation, stale documents, and Options controls. Run the existing full validation suite, coverage, typecheck and all build profiles before merging. Real Chromium validation remains necessary for DNR timing, redirects, reloads, concurrent requests, sleep/resume, DST, and incognito isolation.
