/**
 * Manifest V3 service worker.
 *
 * It owns declarativeNetRequest synchronization, fallback new-tab redirects,
 * focus statistics, schema migration, and every mutation of durable clocks.
 */

import {
  blockHost,
  clearAll,
  migrateLegacyStorage,
  rememberBlockedNavigation,
  replaceBlockedSites,
  syncRules,
  unblockHost,
  setSiteSchedule,
  blockedSiteForUrl,
  reconcileScheduledRules,
} from "./lib/blocklist.js";
import {
  recordBlockedNavigation,
  FOCUS_STATS_KEY,
  applyFocusClockStatsPatchInExistingTransaction,
  recordUnblockAfterCountdown,
  resetFocusStats,
} from "./lib/focus-stats.js";
import { OneTimeAccess } from "./lib/one-time-access.js";
import { normalizeSchedules, SCHEDULE_ALARM, SCHEDULE_KEY } from "./lib/blocker-schedule.js";
import { appendHistory, eventFor, HISTORY_KEY, HISTORY_PAGE_STATS_KEY, NAVIGATION_DEDUPE_KEY, historySummary, navigationDedupe, normalizeHistory, type BlockerHistorySummary } from "./lib/blocker-history.js";
import { ownValue } from "./lib/dictionary.js";
import { getLocalePreference } from "./lib/i18n.js";
import { withStorageLock } from "./lib/storage-lock.js";
import { jsonContentEqual } from "./lib/json-content.js";
import { MAX_NOTE_LENGTH } from "./lib/platform-limits.js";
import { runIndependentEffects } from "./lib/independent-effects.js";
import { containsSplitViewMarker } from "./lib/split-view-markers.js";
import { changedTabNavigationUrl, currentTabNavigationUrl, NewTabRedirectGuard } from "./lib/tab-navigation-change.js";
import { assertRuntimeMutationTarget } from "./lib/runtime-mutation-target.js";
import { clockCommandSnapshot, isMessage, type Ack, type ClockAction, type Message } from "./lib/messages.js";
import { consumeNativeNewTabBypass, openNativeNewTab } from "./lib/native-new-tab.js";
import { BlockedNavigationRegistry, isBlockedPageNavigation, readBlockedDestinationForSender, mayMutateFromBlockedPage, isCurrentBlockedPageSender } from "./lib/blocked-navigation.js";
import {
  completeClockInstance,
  defaultClockForBlock,
  deleteInstanceRuntime,
  getStartPageRuntimeState,
  parseClockAlarmName,
  pauseClockState,
  reconcileStoredClockAlarms,
  rearmClockAlarmIfPending,
  replaceStartPageSettingsWithRuntime,
  resetAllClockRuntimeWithAlarms,
  resetClockState,
  resetStartPageData,
  startClockState,
  mutateStartPageRuntimeStateWithAlarmsAndStorageEffect,
  pomodoroFocusElapsedMs,
  updateStartPageRuntimeState,
} from "./lib/start-page-runtime.js";
import {
  blockTitleKey,
  blockUsesDefaultTitle,
  getStartPageSettings,
  type ClockRuntimeState,
  type LocalTask,
  type StartPageSettings,
} from "./lib/start-page-settings.js";

const START_TAB_PAGE = "newtab.html";
const NEW_TAB_INTERNAL_SCHEMES = new Set([
  "chrome:",
  "chrome-search:",
  "chrome-untrusted:",
  "edge:",
  "brave:",
  "opera:",
  "vivaldi:",
  "comet:",
  "perplexity:",
]);

interface HandlerResult {
  historySummary?: BlockerHistorySummary;
  accessToken?: string;
  changed?: boolean;
  runtimeUpdatedAt?: number;
  savedSettings?: StartPageSettings;
  blockedUrl?: string;
  savedTasks?: LocalTask[];
  savedLinkPage?: number;
  notificationFailed?: true;
}

let runtimeJob: Promise<unknown> = Promise.resolve();
let statsJob: Promise<void> = Promise.resolve();
let nativeTabJob: Promise<void> = Promise.resolve();
const blockedNavigations = new BlockedNavigationRegistry(() => chrome.storage.session);
const blockedPageUrl = (): string => chrome.runtime.getURL("blocked.html");
const oneTimeAccess=new OneTimeAccess(
  (sender,site)=>isCurrentBlockedPageSender(sender,blockedPageUrl(),site,id=>chrome.tabs.get(id),id=>chrome.webNavigation.getFrame({tabId:id,frameId:0})),
  (tab,site)=>blockedNavigations.lookup(tab,site),
  async(site,reason)=>withStorageLock("data-write",async()=>{
    const snapshot=await chrome.storage.local.get(HISTORY_KEY);
    await chrome.storage.local.set({[HISTORY_KEY]:appendHistory(snapshot[HISTORY_KEY],[eventFor(site,"access","access",Date.now(),reason)])});
  }),
  blockedSiteForUrl,
);
void oneTimeAccess.recover().catch(ignoreBackgroundError);

const newTabRedirectGuard = new NewTabRedirectGuard({
  isEligible: (url) => !isStartTabUrl(url) && isBrowserNewTabUrl(url),
  getTab: (tabId) => chrome.tabs.get(tabId),
  shouldBypass: shouldBypassNativeNewTab,
  isEnabled: shouldRedirectBrowserNewTabs,
  redirect: async (tabId) => {
    try {
      await chrome.tabs.update(tabId, { url: chrome.runtime.getURL(START_TAB_PAGE) });
    } catch {
      // Some Chromium-derived browsers do not expose their internal new tab page.
    }
  },
});

function ignoreBackgroundError(): void {
  // Event listeners cannot surface async failures to callers in MV3.
}

function runStatsJob(operation: () => Promise<void>): Promise<void> {
  const next = statsJob.catch(ignoreBackgroundError).then(operation);
  statsJob = next;
  return next;
}

function runRuntimeJob<T>(operation: () => Promise<T>): Promise<T> {
  const next = runtimeJob.catch(ignoreBackgroundError).then(operation);
  runtimeJob = next;
  return next;
}

chrome.runtime.onInstalled.addListener(() => {
  void migrateAndSyncRules().catch(ignoreBackgroundError);
});

chrome.runtime.onStartup.addListener(() => {
  void migrateAndSyncRules().catch(ignoreBackgroundError);
});

chrome.tabs.onCreated.addListener((tab) => {
  void newTabRedirectGuard.observe(tab.id, currentTabNavigationUrl(tab)).catch(ignoreBackgroundError);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const url = changedTabNavigationUrl(changeInfo);
  if (!url) return;
  void newTabRedirectGuard.observe(tabId, url).catch(ignoreBackgroundError);
});

chrome.tabs.onRemoved.addListener((tabId) => newTabRedirectGuard.cancel(tabId));
chrome.tabs.onRemoved.addListener((tabId) => {
  void blockedNavigations.forget(tabId).catch(ignoreBackgroundError);
  void oneTimeAccess.end(tabId).catch(ignoreBackgroundError);
});

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0 || !details.url || isBlockedPageNavigation(details.url, blockedPageUrl())) return;
  if (!oneTimeAccess.observe(details.tabId, details.url)) {
    void rememberIfBlocked(details.tabId, details.url, details.timeStamp).catch(ignoreBackgroundError);
  }
});

// onSendHeaders is observed after DNR has made its request decision.
chrome.webRequest?.onSendHeaders?.addListener(details=>{
  if(details.tabId>=0&&details.type==="main_frame")void oneTimeAccess.sent(details.tabId,details.url).catch(ignoreBackgroundError);
},{urls:["<all_urls>"],types:["main_frame"]});
chrome.webNavigation.onCommitted?.addListener(details=>{
  if(details.frameId===0&&!isBlockedPageNavigation(details.url,blockedPageUrl()))void oneTimeAccess.end(details.tabId).catch(ignoreBackgroundError);
});
chrome.webNavigation.onErrorOccurred?.addListener(details=>{
  if(details.frameId===0)void oneTimeAccess.end(details.tabId).catch(ignoreBackgroundError);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if(oneTimeAccess.alarm(alarm.name))return;
  if(alarm.name==="blocker-history-retention"){void pruneHistory().catch(ignoreBackgroundError);return;}
  if (alarm.name === SCHEDULE_ALARM) { void reconcileSchedules().catch(ignoreBackgroundError); return; }
  const parsed = parseClockAlarmName(alarm.name);
  if (!parsed) return;
  void runRuntimeJob(() => finishClockAlarm(parsed.instanceId, parsed.token)).catch(ignoreBackgroundError);
});

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse: (ack: Ack) => void) => {
    if (!isMessage(message)) {
      sendResponse({ ok: false, error: "Unsupported message" });
      return false;
    }
    handle(message, sender)
      .then((result) => sendResponse({ ok: true, ...(result ?? {}) }))
      .catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  },
);

function runNativeTabJob(operation: () => Promise<void>): Promise<void> {
  const next = nativeTabJob.catch(ignoreBackgroundError).then(operation);
  nativeTabJob = next;
  return next;
}

async function handle(message: Message, sender: chrome.runtime.MessageSender): Promise<HandlerResult | void> {
  if ((message.type === "unblock" || message.type === "record-unblock")
    && !mayMutateFromBlockedPage(sender, blockedPageUrl(), message.host)) {
    throw new Error("Blocked page mutation requires an active top-level document for the requested site");
  }
  switch (message.type) {
    case "blocked-history-summary":
    case "reconcile-blocked-schedule": {
      if(!await isCurrentBlockedPageSender(sender,blockedPageUrl(),message.host,
        id=>chrome.tabs.get(id),id=>chrome.webNavigation.getFrame({tabId:id,frameId:0})))throw new Error("Blocked document changed");
      if(message.type==="reconcile-blocked-schedule"){await reconcileScheduledRules();return {};}
      if(sender.tab?.incognito||chrome.extension?.inIncognitoContext)return {};
      await statsJob.catch(ignoreBackgroundError);
      if(!await isCurrentBlockedPageSender(sender,blockedPageUrl(),message.host,id=>chrome.tabs.get(id),id=>chrome.webNavigation.getFrame({tabId:id,frameId:0})))return {};
      const raw=await withStorageLock("data-write",()=>chrome.storage.local.get([HISTORY_KEY,HISTORY_PAGE_STATS_KEY]));
      return raw[HISTORY_PAGE_STATS_KEY]===true?{historySummary:historySummary(normalizeHistory(raw[HISTORY_KEY]),message.host)}:{};
    }
    case "set-blocker-page-stats": {
      if(sender.tab?.incognito||chrome.extension?.inIncognitoContext)throw new Error("History is unavailable in incognito");
      if(!sender.url||!isBlockedPageNavigation(sender.url,chrome.runtime.getURL("options.html"))||sender.frameId!==0)throw new Error("Options page required");
      await withStorageLock("data-write",()=>chrome.storage.local.set({[HISTORY_PAGE_STATS_KEY]:message.enabled}));break;
    }
    case "begin-one-time-access": return {accessToken:await oneTimeAccess.begin(sender,message.host,message.reason)};
    case "finish-one-time-access": await oneTimeAccess.finish(sender,message.host,message.token); break;
    case "cancel-one-time-access": await oneTimeAccess.cancel(sender,message.host,message.token); break;
    case "set-site-schedule": {
      if (!sender.url || !isBlockedPageNavigation(sender.url,chrome.runtime.getURL("options.html")) || sender.frameId !== 0) throw new Error("Options page required");
      await setSiteSchedule(message.host, message.schedule, message.expected); break;
    }
    case "clear-blocker-history": {
      if(sender.tab?.incognito||chrome.extension?.inIncognitoContext)throw new Error("History is unavailable in incognito");
      if (!sender.url || !isBlockedPageNavigation(sender.url,chrome.runtime.getURL("options.html")) || sender.frameId !== 0) throw new Error("Options page required");
      await withStorageLock("data-write",()=>chrome.storage.local.set({[HISTORY_KEY]:normalizeHistory(null)})); break;
    }
    case "block": await blockHost(message.host, message.popupTargetHost); break;
    case "unblock": {
      const fromBlockedPage = !!sender.url && isBlockedPageNavigation(sender.url, blockedPageUrl());
      const assertCurrent = fromBlockedPage ? async () => {
        if (!await isCurrentBlockedPageSender(
          sender, blockedPageUrl(), message.host,
          (id) => chrome.tabs.get(id),
          (id) => chrome.webNavigation.getFrame({ tabId: id, frameId: 0 }),
        )) throw new Error("Blocked page changed before unblocking; no site was removed");
      } : undefined;
      const changed = await unblockHost(message.host, assertCurrent, message.popupTargetHost);
      // The worker owns the commit boundary. A closed or navigated
      // interstitial must not lose the count, and a duplicate/no-op
      // unblock must not increment it. Statistics are best-effort:
      // their failure cannot undo a committed blocklist change.
      if (changed && fromBlockedPage) {
        await runStatsJob(() => recordUnblockAfterCountdown(message.host)).catch(ignoreBackgroundError);
      }
      return { changed };
    }
    case "clear": await clearAll(message.expectedSites); break;
    case "replace-blocked-sites": await replaceBlockedSites(message.sites); break;
    case "open-native-new-tab": await runNativeTabJob(openNativeNewTab); break;
    case "reset-start-page": await runRuntimeJob(async () => { await resetStartPageData(); }); break;
    case "replace-start-page-settings": return {
      savedSettings: await runRuntimeJob(() => replaceStartPageSettingsWithRuntime(
        message.settings,
        message.expectedSettingsUpdatedAt,
        message.expectedRuntimeUpdatedAt,
        message.localeChange,
        message.completeOnboarding,
      )),
    };
    case "clock-action": return runRuntimeJob(() => performClockAction(message.instanceId, message.action, message.expectedCompletionToken, message.expectedClockState));
    case "complete-clock": return runRuntimeJob(() => finishClockCompletion(message.instanceId, message.token));
    case "reset-clocks": await runRuntimeJob(resetAllClocks); break;
    case "runtime-note": return { runtimeUpdatedAt: await runRuntimeJob(() => updateRuntimeNote(message.instanceId, message.value, message.expectedValue, message.expectedBlockUpdatedAt)) };
    case "runtime-tasks": return runRuntimeJob(() => updateRuntimeTasks(message.instanceId, message.tasks, message.expectedTasks));
    case "runtime-link-page": return runRuntimeJob(() => updateRuntimeLinkPage(message.instanceId, message.page, message.expectedPage));
    case "delete-instance-runtime": await runRuntimeJob(() => deleteInstanceRuntime(
      message.instanceId,
      message.expectedBlockUpdatedAt,
      message.expectedRuntimeUpdatedAt,
    )); break;
    case "blocked-original-url": {
      // Only the actual blocked page can retrieve its own tab's destination.
      const blockedUrl = await readBlockedDestinationForSender(
        sender, blockedPageUrl(), message.host,
        (id) => chrome.tabs.get(id),
        (id, host) => blockedNavigations.lookup(id, host),
        (id) => chrome.webNavigation.getFrame({ tabId: id, frameId: 0 }),
      );
      return blockedUrl ? { blockedUrl } : {};
    }
    // Compatibility with pages mounted before the worker was updated.
    // A standalone report can no longer create a second count.
    case "record-unblock": break;
    case "reset-stats": await runStatsJob(resetFocusStats); break;
  }
}

export function sameTasks(left: readonly LocalTask[], right: readonly LocalTask[]): boolean {
  return jsonContentEqual(left, right);
}

async function updateRuntimeNote(instanceId: string, value: string, expectedValue: string, expectedBlockUpdatedAt?: number): Promise<number> {
  const saved = await updateStartPageRuntimeState((runtime, settings) => {
    const block = assertRuntimeMutationTarget(settings, instanceId, "note");
    // A restore/recreated block can contain exactly the old note text.
    // Reject the old editor's token before comparing the text baseline.
    if (expectedBlockUpdatedAt !== undefined && block.updatedAt !== expectedBlockUpdatedAt) {
      throw new Error("Start Tab note block changed in another extension context; latest data was kept");
    }
    const current = ownValue(runtime.notes, instanceId) ?? "";
    if (current !== expectedValue) {
      throw new Error("Start Tab note changed in another extension context; latest data was kept");
    }
    runtime.notes[instanceId] = value.slice(0, MAX_NOTE_LENGTH);
    return runtime;
  });
  return saved.updatedAt;
}

async function updateRuntimeTasks(instanceId: string, tasks: LocalTask[], expectedTasks: LocalTask[]): Promise<HandlerResult> {
  const saved = await updateStartPageRuntimeState((runtime, settings) => {
    assertRuntimeMutationTarget(settings, instanceId, "tasks");
    const current = ownValue(runtime.tasks, instanceId) ?? [];
    if (!sameTasks(current, expectedTasks)) {
      throw new Error("Start Tab tasks changed in another extension context; latest data was kept");
    }
    // Do not trust a page's wall-clock timestamps for optimistic task
    // tokens. Two toggles in the same millisecond (or after a clock
    // rollback) must not resurrect the original compare-and-swap value.
    const previous = new Map(current.map((task) => [task.id, task]));
    const floor = Math.max(runtime.updatedAt, ...current.map((task) => task.updatedAt));
    const revision = floor + 1;
    if (!Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Start Tab task revision exceeds the safe integer range");
    }
    runtime.tasks[instanceId] = tasks.map((task) => {
      const prior = previous.get(task.id);
      if (prior && prior.title === task.title && prior.done === task.done) return prior;
      return { ...task, createdAt: prior?.createdAt ?? revision, updatedAt: revision };
    });
    return runtime;
  });
  return { runtimeUpdatedAt: saved.updatedAt, savedTasks: ownValue(saved.tasks, instanceId) ?? [] };
}

async function updateRuntimeLinkPage(instanceId: string, page: number, expectedPage: number): Promise<HandlerResult> {
  const saved = await updateStartPageRuntimeState((runtime, settings) => {
    assertRuntimeMutationTarget(settings, instanceId, "linkPage");
    const current = ownValue(runtime.linkPages, instanceId) ?? 0;
    if (current !== expectedPage) {
      throw new Error("Start Tab link page changed in another extension context; latest data was kept");
    }
    runtime.linkPages[instanceId] = Math.min(10_000, Math.max(0, Math.round(page)));
    return runtime;
  });
  return { runtimeUpdatedAt: saved.updatedAt, savedLinkPage: ownValue(saved.linkPages, instanceId) ?? 0 };
}

async function performClockAction(instanceId: string, action: ClockAction, expectedCompletionToken?: string, expectedClockState?: string): Promise<HandlerResult | void> {
  const outcome = await mutateStartPageRuntimeStateWithAlarmsAndStorageEffect<{
    next: ClockRuntimeState;
    interruptedMs: number;
    startedWork: boolean;
    occurredAt: number;
  } | string | null>((runtime, settings) => {
    const now = Date.now();
    const block = assertRuntimeMutationTarget(settings, instanceId, "clock");
    const clock = ownValue(runtime.clocks, instanceId) ?? defaultClockForBlock(block);
    // Two pages can display the same Start/Pause button. Apply the intended
    // state under the lock instead of inverting an already changed clock.
    if ((action === "start" && clock.running) || (action === "pause" && !clock.running)) {
      return { state: null, result: null };
    }
    // A stale tab may still display a previous running phase after an
    // alarm or another tab started a new countdown. Do not pause that
    // newer session using a command intended for the old token.
    if (action === "pause" && expectedCompletionToken !== undefined
      && clock.completionToken !== expectedCompletionToken) {
      throw new Error("Start Tab countdown changed in another extension context; retry after refreshing");
    }
    // Reset, stopwatch Pause and Start also need to match the displayed state.
    // Check under the same storage lock, before touching alarms or statistics.
    if (expectedClockState !== undefined && clockCommandSnapshot(clock) !== expectedClockState) {
      throw new Error("Start Tab clock changed in another extension context; retry after refreshing");
    }
    // A late Pause (or legacy Toggle) cannot erase a countdown that
    // already finished while its alarm or page callback was delayed.
    // Return the token without mutating storage; the normal completion
    // transaction rechecks it and owns statistics, alarms and notification.
    if ((action === "pause" || action === "toggle") && clock.running
      && clock.targetAt !== null && clock.targetAt <= now && clock.completionToken) {
      return { state: null, result: clock.completionToken };
    }
    let next: ClockRuntimeState;
    let interruptedMs = 0;
    let startedWork = false;

    if (action === "reset") {
      if (block.type === "pomodoro" && clock.running && clock.phase === "work" && clock.focusSessionStartedAt !== null) {
        interruptedMs = pomodoroFocusElapsedMs(clock, now);
      }
      next = resetClockState(block);
    } else if (clock.running) {
      if (block.type === "pomodoro" && clock.phase === "work" && clock.focusSessionStartedAt !== null) {
        interruptedMs = pomodoroFocusElapsedMs(clock, now);
      }
      next = pauseClockState(clock, now);
      if (next.type === "pomodoro") next.focusSessionStartedAt = null;
    } else {
      startedWork = block.type === "pomodoro" && (clock.phase ?? "work") === "work";
      next = startClockState(clock, now);
    }

    runtime.clocks[instanceId] = next;
    return { state: runtime, result: { next, interruptedMs, startedWork, occurredAt: now } };
  }, [FOCUS_STATS_KEY], async (outcome) => {
    if (!outcome || typeof outcome === "string" || (!outcome.startedWork && outcome.interruptedMs <= 0)) return;
    await applyFocusClockStatsPatchInExistingTransaction({
      startedSessions: outcome.startedWork ? 1 : 0,
      interruptedFocusTimesMs: outcome.interruptedMs > 0 ? [outcome.interruptedMs] : [],
      occurredAt: outcome.occurredAt,
    });
  });
  if (typeof outcome === "string") return finishClockCompletion(instanceId, outcome);
}

async function resetAllClocks(): Promise<void> {
  await resetAllClockRuntimeWithAlarms();
}

async function finishClockAlarm(instanceId: string, token: string): Promise<void> {
  try {
    await finishClockCompletion(instanceId, token);
  } catch (error) {
    try {
      // Avoid a tight retry loop when storage is temporarily unavailable.
      await rearmClockAlarmIfPending(instanceId, token, 30_000);
    } catch (rearmError) {
      throw new AggregateError([error, rearmError], "Clock completion and alarm retry both failed");
    }
    throw error;
  }
  // A clock change or stale token makes this a no-op. An early alarm must
  // still have its original deadline covered even when no page is open.
  await rearmClockAlarmIfPending(instanceId, token, 100);
}

async function finishClockCompletion(instanceId: string, token: string): Promise<HandlerResult | void> {
  const result = await completeClockInstance(instanceId, token);
  // completeClockInstance performs the same durable scheduleClockAlarm reconciliation atomically.
  if (!result.completed || !result.block || !result.clock) return;
  const block = result.block;
  if (!result.notify) return;
  const messageKey = block.type === "pomodoro" ? "pomodoroDone" : "timerDone";
  try {
    const translate = await workerTranslator();
    await chrome.notifications.create(`start-tab-clock-${instanceId}-${token}`, {
      type: "basic",
      iconUrl: "icons/icon.128.png",
      title: blockUsesDefaultTitle(block) ? translate(blockTitleKey(block.type)) : block.title,
      message: translate(messageKey),
    });
  } catch (error) {
    // Runtime, statistics and next-phase alarms have already committed.
    // Never report a failed clock mutation or retry its completion solely
    // because the optional notification could not be delivered.
    console.warn("Start Tab clock completed, but its notification failed", error);
    return { notificationFailed: true };
  }
}

async function workerTranslator(): Promise<(key: string) => string> {
  const fallback = (key: string): string => {
    const native = chrome.i18n.getMessage(key);
    return typeof native === "string" && native.trim() ? native : key;
  };
  try {
    // One committed preference and catalog for the entire notification.
    // A locale change between title and message must not mix languages.
    const override = await withStorageLock("data-write", getLocalePreference);
    if (override === "auto") return fallback;
    const response = await fetch(chrome.runtime.getURL(`_locales/${override}/messages.json`));
    if (!response.ok) return fallback;
    const catalog: unknown = await response.json();
    if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) return fallback;
    const entries = catalog as Record<string, unknown>;
    return (key: string): string => {
      const entry = Object.hasOwn(entries, key) ? entries[key] : undefined;
      const localized = entry && typeof entry === "object" && !Array.isArray(entry)
        && Object.hasOwn(entry, "message") ? (entry as Record<string, unknown>).message : undefined;
      return typeof localized === "string" && localized.trim() ? localized : fallback(key);
    };
  } catch {
    return fallback;
  }
}

async function reconcileClockAlarms(): Promise<void> {
  await reconcileStoredClockAlarms();
}

async function shouldRedirectBrowserNewTabs(): Promise<boolean> {
  const manifest = chrome.runtime.getManifest();
  if (manifest.chrome_url_overrides?.newtab !== START_TAB_PAGE) return false;
  return (await getStartPageSettings()).startTab.enabled;
}

async function shouldBypassNativeNewTab(tabId: number): Promise<boolean> {
  return consumeNativeNewTabBypass(tabId);
}

function isStartTabUrl(url: string): boolean {
  return url === chrome.runtime.getURL(START_TAB_PAGE);
}

function isBrowserNewTabUrl(url: string): boolean {
  if (url === "about:newtab") return true;
  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol.toLowerCase();
    if (!NEW_TAB_INTERNAL_SCHEMES.has(protocol)) return false;
    // Match browser-owned new-tab endpoints, not arbitrary internal
    // settings/help pages whose hostname or path happens to mention them.
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    const root = path === "" || path === "/";
    const isNewTab = ["newtab", "new-tab", "new_tab", "new-tab-page", "new-tab-page-third-party"].includes(host) && root
      || host === "local-ntp" && (root || path === "/local-ntp.html");
    if (!isNewTab || parsed.username || parsed.password || parsed.port) return false;
    // Parse once and apply the same validated URL to both eligibility and
    // split-picker exclusion. Query/hash markers still forbid redirects.
    const haystack = `${parsed.protocol}//${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`;
    return !containsSplitViewMarker(haystack);
  } catch {
    return false;
  }
}

async function rememberIfBlocked(tabId: number, url: string, timestamp?: number): Promise<void> {
  let matched: string | null = null;
  let staleRule=false;
  try {
    await blockedNavigations.observe(tabId, url, async (destination) => {
      matched = await rememberBlockedNavigation(destination,()=>{staleRule=true;});
      return matched;
    });
  } finally {
    // Preserve statistics independently if session storage failed after
    // matching/remembering the host in the existing local transaction.
    if (matched && !staleRule) {
      const at=typeof timestamp==="number"&&Number.isFinite(timestamp)?Math.floor(timestamp):Date.now();
      const id="nav:"+tabId+":"+(timestamp??crypto.randomUUID());
      await runStatsJob(()=>recordBlockedNavigation(matched!,id,at));
    }
  }
}

async function migrateAndSyncRules(): Promise<void> {
  // Settings migration and alarms are independent of DNR reconciliation.
  // A damaged layout must not prevent startup repair of the site blocker,
  // and a blocker migration error must not prevent clock recovery.
  await runIndependentEffects([
    async () => {
      const settings = await getStartPageSettings();
      await getStartPageRuntimeState(settings);
    },
    reconcileClockAlarms,
    async () => {
      await migrateLegacyStorage();
      await syncRules();
    },
  ], "Start Tab startup reconciliation was incomplete");
}

let scheduleJob:Promise<void>=Promise.resolve();
function reconcileSchedules():Promise<void>{
  const next=scheduleJob.catch(ignoreBackgroundError).then(reconcileSchedulesOnce);
  scheduleJob=next;return next;
}
async function reconcileSchedulesOnce(): Promise<void> {
  const stored=await chrome.storage.local.get(SCHEDULE_KEY);
  if (!stored[SCHEDULE_KEY] || !Object.keys(stored[SCHEDULE_KEY]).length) {
    if(await chrome.alarms.get(SCHEDULE_ALARM))await chrome.alarms.clear(SCHEDULE_ALARM); return;
  }
  try { await reconcileScheduledRules(); }
  finally {
    // Re-arm even if a transient DNR failure prevented this reconciliation.
    const now=Date.now();
    const schedules=normalizeSchedules(stored[SCHEDULE_KEY],Object.keys(stored[SCHEDULE_KEY]));
    const expiries=Object.values(schedules).map(s=>s.until).filter((t):t is number=>typeof t==="number"&&t>now);
    await chrome.alarms.create(SCHEDULE_ALARM,{when:Math.min(Math.floor(now/60000)*60000+60000,...expiries)});
  }
}
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area==="local" && Object.hasOwn(changes,SCHEDULE_KEY)) void reconcileSchedules().catch(ignoreBackgroundError);
});
void reconcileSchedules().catch(ignoreBackgroundError);
// Alarms may be delayed during sleep. Focus changes give a resumed browser
// another chance to restore the current schedule without changing settings.
chrome.windows?.onFocusChanged?.addListener(()=>void reconcileSchedules().catch(ignoreBackgroundError));

async function pruneHistory():Promise<void>{
  if(chrome.extension?.inIncognitoContext)return;
  await withStorageLock("data-write",async()=>{
    const snapshot=await chrome.storage.local.get([HISTORY_KEY,NAVIGATION_DEDUPE_KEY]);
    const raw=snapshot[HISTORY_KEY],next=normalizeHistory(raw);
    if(JSON.stringify(raw)!==JSON.stringify(next))await chrome.storage.local.set({[HISTORY_KEY]:next});
    if(Object.hasOwn(snapshot,NAVIGATION_DEDUPE_KEY)){
      const dedupe=navigationDedupe(snapshot[NAVIGATION_DEDUPE_KEY]);
      if(Object.keys(dedupe).length)await chrome.storage.local.set({[NAVIGATION_DEDUPE_KEY]:dedupe});
      else await chrome.storage.local.remove(NAVIGATION_DEDUPE_KEY);
    }
  });
  await chrome.alarms.create("blocker-history-retention",{periodInMinutes:1440});
}
chrome.runtime.onInstalled.addListener(()=>void pruneHistory().catch(ignoreBackgroundError));
chrome.runtime.onStartup.addListener(()=>void pruneHistory().catch(ignoreBackgroundError));
