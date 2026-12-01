/** Messages exchanged between extension pages and the service worker. */

import {
  MAX_BLOCKED_SITES,
  MAX_CUSTOM_THEMES,
  MAX_LOCAL_TASKS_PER_INSTANCE,
  MAX_LOCAL_TASK_TITLE_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_START_PAGE_BLOCKS,
} from "./platform-limits.js";
import type { ClockRuntimeState, LocalTask, StartPageSettings } from "./start-page-types.js";
import { isLocalePreference, type LocaleChange } from "./i18n.js";

export type ClockAction = "toggle" | "start" | "pause" | "reset";

/** Stable fingerprint of the displayed clock, independent of object property order. */
export function clockCommandSnapshot(clock: ClockRuntimeState): string {
  return JSON.stringify([clock.type, clock.running, clock.startedAt, clock.accumulatedMs,
    clock.durationMs, clock.targetAt, clock.phase, clock.focusSessionStartedAt,
    clock.completionToken, clock.lastCompletedToken]);
}

export type Message =
  | { type: "block"; host: string; popupTargetHost?: string }
  | { type: "unblock"; host: string; popupTargetHost?: string }
  | { type: "clear"; expectedSites: string[] }
  | { type: "replace-blocked-sites"; sites: string[] }
  | { type: "open-native-new-tab" }
  | { type: "reset-start-page" }
  | { type: "replace-start-page-settings"; settings: unknown; expectedSettingsUpdatedAt: number; expectedRuntimeUpdatedAt: number; localeChange?: LocaleChange; completeOnboarding?: true }
  | { type: "clock-action"; instanceId: string; action: ClockAction; expectedCompletionToken?: string; expectedClockState?: string }
  | { type: "complete-clock"; instanceId: string; token: string }
  | { type: "reset-clocks" }
  | { type: "runtime-note"; instanceId: string; value: string; expectedValue: string; expectedBlockUpdatedAt?: number }
  | { type: "runtime-tasks"; instanceId: string; tasks: LocalTask[]; expectedTasks: LocalTask[] }
  | { type: "runtime-link-page"; instanceId: string; page: number; expectedPage: number }
  | { type: "delete-instance-runtime"; instanceId: string; expectedBlockUpdatedAt: number; expectedRuntimeUpdatedAt: number }
  | { type: "blocked-original-url"; host: string }
  | { type: "record-unblock"; host: string }
  | { type: "reset-stats" }
  | { type: "set-site-schedule"; host: string; schedule: import("./blocker-schedule.js").SiteSchedule | null; expected: import("./blocker-schedule.js").SiteSchedule | null }
  | { type: "clear-blocker-history" }
  | { type: "set-blocker-page-stats"; enabled: boolean }
  | { type: "blocked-history-summary" | "reconcile-blocked-schedule"; host: string }
  | { type: "begin-one-time-access"; host: string; reason: string }
  | { type: "finish-one-time-access" | "cancel-one-time-access"; host: string; token: string };

export interface Ack { historySummary?: import("./blocker-history.js").BlockerHistorySummary; accessToken?: string; ok: boolean; error?: string; changed?: boolean; runtimeUpdatedAt?: number; savedSettings?: StartPageSettings; blockedUrl?: string; savedTasks?: LocalTask[]; savedLinkPage?: number; notificationFailed?: true }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function isLocalTask(value: unknown): value is LocalTask {
  return isRecord(value)
    && isSafeIdentifier(value.id)
    && typeof value.title === "string"
    && value.title.length <= MAX_LOCAL_TASK_TITLE_LENGTH
    && typeof value.done === "boolean"
    && typeof value.createdAt === "number"
    && Number.isFinite(value.createdAt)
    && typeof value.updatedAt === "number"
    && Number.isFinite(value.updatedAt);
}

export function isMessage(value: unknown): value is Message {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "block":
    case "unblock":
      return typeof value.host === "string" && value.host.length <= 2048
        && (value.popupTargetHost === undefined || (typeof value.popupTargetHost === "string"
          && value.popupTargetHost.length > 0 && value.popupTargetHost.length <= 2048));
    case "begin-one-time-access":
      return typeof value.host==="string"&&value.host.length<=2048&&typeof value.reason==="string"&&value.reason.trim().length>0&&value.reason.length<=500;
    case "finish-one-time-access":
    case "cancel-one-time-access":
      return typeof value.host==="string"&&value.host.length<=2048&&isSafeIdentifier(value.token);
    case "set-site-schedule":
      return typeof value.host === "string" && value.host.length <= 2048 && (value.schedule === null || isRecord(value.schedule)) && (value.expected === null || isRecord(value.expected));
    case "clear-blocker-history": return true;
    case "set-blocker-page-stats": return typeof value.enabled==="boolean";
    case "blocked-history-summary":
    case "reconcile-blocked-schedule": return typeof value.host==="string"&&value.host.length<=2048;
    case "record-unblock":
    case "blocked-original-url":
      return typeof value.host === "string" && value.host.length <= 2048;
    case "clear":
      return Array.isArray(value.expectedSites)
        && value.expectedSites.length <= MAX_BLOCKED_SITES
        && value.expectedSites.every((site) => typeof site === "string" && site.length > 0 && site.length <= 2048);
    case "open-native-new-tab":
    case "reset-start-page":
    case "reset-clocks":
    case "reset-stats":
      return true;
    case "replace-blocked-sites":
      return Array.isArray(value.sites)
        && value.sites.length <= MAX_BLOCKED_SITES
        && value.sites.every((site) => typeof site === "string" && site.length <= 2048);
    case "replace-start-page-settings":
      return isRecord(value.settings)
        && isRecord(value.settings.layout)
        && Array.isArray(value.settings.layout.blocks)
        && value.settings.layout.blocks.length <= MAX_START_PAGE_BLOCKS
        && isRecord(value.settings.themes)
        && Array.isArray(value.settings.themes.customThemes)
        && value.settings.themes.customThemes.length <= MAX_CUSTOM_THEMES
        && typeof value.expectedSettingsUpdatedAt === "number"
        && Number.isInteger(value.expectedSettingsUpdatedAt)
        && value.expectedSettingsUpdatedAt >= 0
        && value.expectedSettingsUpdatedAt <= Number.MAX_SAFE_INTEGER
        && typeof value.expectedRuntimeUpdatedAt === "number"
        && Number.isInteger(value.expectedRuntimeUpdatedAt)
        && value.expectedRuntimeUpdatedAt >= 0
        && value.expectedRuntimeUpdatedAt <= Number.MAX_SAFE_INTEGER
        && (value.localeChange === undefined || (isRecord(value.localeChange)
          && isLocalePreference(value.localeChange.expected)
          && isLocalePreference(value.localeChange.preference)))
        && (value.completeOnboarding === undefined || value.completeOnboarding === true);
    case "clock-action":
      return isSafeIdentifier(value.instanceId) && (value.action === "toggle" || value.action === "start"
        || value.action === "pause" || value.action === "reset")
        && (value.expectedCompletionToken === undefined || (value.action === "pause" && isSafeIdentifier(value.expectedCompletionToken)))
        && (value.expectedClockState === undefined || (value.action !== "toggle"
          && typeof value.expectedClockState === "string" && value.expectedClockState.length > 0 && value.expectedClockState.length <= 4096));
    case "complete-clock":
      return isSafeIdentifier(value.instanceId) && isSafeIdentifier(value.token);
    case "runtime-note":
      return isSafeIdentifier(value.instanceId)
        && typeof value.value === "string" && value.value.length <= MAX_NOTE_LENGTH
        && typeof value.expectedValue === "string" && value.expectedValue.length <= MAX_NOTE_LENGTH
        && (value.expectedBlockUpdatedAt === undefined || (typeof value.expectedBlockUpdatedAt === "number"
          && Number.isSafeInteger(value.expectedBlockUpdatedAt) && value.expectedBlockUpdatedAt >= 0));
    case "runtime-tasks":
      return isSafeIdentifier(value.instanceId)
        && Array.isArray(value.tasks) && value.tasks.length <= MAX_LOCAL_TASKS_PER_INSTANCE && value.tasks.every(isLocalTask)
        && Array.isArray(value.expectedTasks) && value.expectedTasks.length <= MAX_LOCAL_TASKS_PER_INSTANCE && value.expectedTasks.every(isLocalTask);
    case "runtime-link-page":
      return isSafeIdentifier(value.instanceId) && typeof value.page === "number"
        && Number.isInteger(value.page) && value.page >= 0 && value.page <= 10_000
        && typeof value.expectedPage === "number" && Number.isInteger(value.expectedPage)
        && value.expectedPage >= 0 && value.expectedPage <= 10_000;
    case "delete-instance-runtime":
      return isSafeIdentifier(value.instanceId)
        && typeof value.expectedBlockUpdatedAt === "number"
        && Number.isInteger(value.expectedBlockUpdatedAt)
        && value.expectedBlockUpdatedAt >= 0
        && value.expectedBlockUpdatedAt <= Number.MAX_SAFE_INTEGER
        && typeof value.expectedRuntimeUpdatedAt === "number"
        && Number.isInteger(value.expectedRuntimeUpdatedAt)
        && value.expectedRuntimeUpdatedAt >= 0
        && value.expectedRuntimeUpdatedAt <= Number.MAX_SAFE_INTEGER;
    default:
      return false;
  }
}

export async function sendMessage(message: Message): Promise<Ack> {
  const response = await chrome.runtime.sendMessage(message) as Ack | undefined;
  if (!response || response.ok !== true) {
    throw new Error(response?.error || "The service worker did not acknowledge the request");
  }
  return response;
}
