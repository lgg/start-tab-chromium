import { normalizeBackupLastBlockedUrls, type BackupCollectionMode } from "./backup-blocked-urls.js";
import {
  assertBlockedSiteCapacity,
  normalizeBlockedSites,
  readDynamicRulesSnapshot,
  restoreDynamicRulesSnapshot,
  syncRulesInCurrentTransaction,
} from "./blocklist.js";
import {
  DATA_REVISION_KEY,
  assertStartTabDataRevisionUnchanged,
  markStartTabDataChanged,
  readStartTabDataRevisionSnapshot,
} from "./data-revision.js";
import { runIndependentEffects } from "./independent-effects.js";
import { localePreferenceFromStored } from "./i18n.js";
import { restampRestoredState } from "./backup-restore-revisions.js";
import { appendHistory, eventFor, HISTORY_KEY } from "./blocker-history.js";
import { normalizeSchedules, SCHEDULE_KEY } from "./blocker-schedule.js";
import type { SyncMeta } from "./chrome-sync.js";
import { START_PAGE_SCHEMA_VERSION, RUNTIME_SCHEMA_VERSION, type StartPageSettings, type StartPageRuntimeState } from "./start-page-types.js";
import { withStorageLock } from "./storage-lock.js";
import { FOCUS_STATS_KEY, FOCUS_STATS_SCHEMA_VERSION, isFutureFocusStatsSchema, normalizeFocusStats } from "./focus-stats.js";
import {
  MAX_BLOCKED_SITES,
  MAX_CUSTOM_THEMES,
  MAX_LOCAL_TASKS_PER_INSTANCE,
  MAX_START_PAGE_BLOCKS,
} from "./platform-limits.js";
import {
  LEGACY_INSTANCE_RUNTIME_KEY,
  START_PAGE_RUNTIME_KEY,
  isFutureRuntimeSchema,
  normalizeRuntimeState,
  readClockAlarmSnapshot,
  reconcileClockAlarmsForRuntime,
  restoreClockAlarmSnapshot,
} from "./start-page-runtime.js";
import {
  START_PAGE_SETTINGS_KEY,
  isFutureStartPageSchema,
  isRecord,
  isBlockType,
  isSingletonBlockType,
  safeWebUrl,
  safeWebUrlTemplate,
  normalizeStartPageSettings,
} from "./start-page-settings.js";

export const BACKUP_VERSION = 4;
export const PRE_IMPORT_BACKUP_KEY = "startTabPreImportBackup";
export const LOCAL_SYNC_META_KEY = "startTabLocalSyncMeta";

const LEGACY_BLOCKED_SITES_KEY = "blocked";
const STORAGE_KEYS = [
  "blockedSites",
  "lastBlockedUrls",
  SCHEDULE_KEY,
  START_PAGE_SETTINGS_KEY,
  START_PAGE_RUNTIME_KEY,
  "startPageOnboarding",
  "localeOverride",
  FOCUS_STATS_KEY,
] as const;

const SNAPSHOT_KEYS = [...STORAGE_KEYS, LEGACY_BLOCKED_SITES_KEY, LEGACY_INSTANCE_RUNTIME_KEY] as const;
const ROLLBACK_KEYS = [...SNAPSHOT_KEYS, PRE_IMPORT_BACKUP_KEY, DATA_REVISION_KEY, LOCAL_SYNC_META_KEY, HISTORY_KEY] as const;

export type BackupStorageKey = (typeof STORAGE_KEYS)[number];

export interface BackupBundle {
  app: "Start Tab";
  version: number;
  exportedAt: string;
  snapshotId: string;
  /** Explicit completeness marker; historical v4 exports could omit sections. */
  complete?: true;
  schema: {
    version: number;
    storageKeys: string[];
  };
  storage: Record<string, unknown>;
}

export interface BackupImportOptions {
  dataRevisionAt?: number;
  expectedCurrentDataRevision?: number;
  expectedCurrentDataRevisionFallback?: number;
  expectedCurrentStoredDataRevision?: number | null;
  revisionConflictMessage?: string;
  /** Internal Browser Sync baseline; never read from imported JSON. */
  syncBaseline?: SyncMeta;
}

export interface ExportedBackupSnapshot {
  bundle: BackupBundle;
  dataRevision: number;
  dataRevisionFallback: number;
  storedDataRevision: number | null;
}

export interface BackupImportReport {
  sourceVersion: number;
  targetVersion: number;
  migrated: boolean;
  importedKeys: string[];
}

interface BackupLike {
  app: "Start Tab";
  version: number;
  exportedAt: string;
  snapshotId?: string;
  complete?: true;
  schema?: BackupBundle["schema"];
  storage: Record<string, unknown>;
}

function backupId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isBackupLike(value: unknown): value is BackupLike {
  return isRecord(value)
    && value.app === "Start Tab"
    && typeof value.version === "number"
    && Number.isInteger(value.version)
    && value.version >= 1
    && value.version <= BACKUP_VERSION
    && isIsoTimestamp(value.exportedAt)
    && isRecord(value.storage);
}

function normalizeOnboarding(value: unknown): Record<string, boolean> {
  return { onboarded: isRecord(value) && value.onboarded === true };
}

function normalizeLocale(value: unknown): "en" | "ru" | null {
  const preference = localePreferenceFromStored(value);
  return preference === "auto" ? null : preference;
}

type StorageNormalizationMode = BackupCollectionMode;

function normalizeBackupBlockedSites(
  source: Record<string, unknown>,
  mode: StorageNormalizationMode,
): string[] {
  const current = Array.isArray(source.blockedSites) ? source.blockedSites : [];
  const legacy = Array.isArray(source[LEGACY_BLOCKED_SITES_KEY]) ? source[LEGACY_BLOCKED_SITES_KEY] : [];
  const normalized = normalizeBlockedSites([...current, ...legacy]);
  if (mode === "strict-import") {
    assertBlockedSiteCapacity(normalized);
    return normalized;
  }
  return normalized.slice(0, MAX_BLOCKED_SITES);
}

function assertSupportedSchemas(storage: Record<string, unknown>): void {
  if (isFutureStartPageSchema(storage[START_PAGE_SETTINGS_KEY])) {
    throw new Error("This backup contains Start Tab settings from a newer extension version");
  }
  if (isFutureRuntimeSchema(storage[START_PAGE_RUNTIME_KEY])) {
    throw new Error("This backup contains Start Tab runtime data from a newer extension version");
  }
  if (isFutureFocusStatsSchema(storage[FOCUS_STATS_KEY])) {
    throw new Error("This backup contains focus statistics from a newer extension version");
  }
}

function assertArrayCapacity(value: unknown, maximum: number, label: string): void {
  if (Array.isArray(value) && value.length > maximum) {
    throw new Error(`Start Tab backup contains more than ${maximum} ${label}`);
  }
}

function assertTaskCollectionCapacity(value: unknown, label: string): void {
  if (!isRecord(value)) return;
  for (const [instanceId, tasks] of Object.entries(value)) {
    assertArrayCapacity(tasks, MAX_LOCAL_TASKS_PER_INSTANCE, `${label} tasks for instance ${instanceId}`);
  }
}

function assertCollectionCapacity(storage: Record<string, unknown>): void {
  const settings = isRecord(storage[START_PAGE_SETTINGS_KEY]) ? storage[START_PAGE_SETTINGS_KEY] : {};
  const layout = isRecord(settings.layout) ? settings.layout : {};
  const themes = isRecord(settings.themes) ? settings.themes : {};
  assertArrayCapacity(layout.blocks, MAX_START_PAGE_BLOCKS, "block instances");
  assertArrayCapacity(themes.customThemes, MAX_CUSTOM_THEMES, "custom themes");

  const runtime = isRecord(storage[START_PAGE_RUNTIME_KEY]) ? storage[START_PAGE_RUNTIME_KEY] : {};
  const legacyRuntime = isRecord(storage[LEGACY_INSTANCE_RUNTIME_KEY]) ? storage[LEGACY_INSTANCE_RUNTIME_KEY] : {};
  assertTaskCollectionCapacity(runtime.tasks, "runtime");
  assertTaskCollectionCapacity(legacyRuntime.localTasks, "legacy runtime");
  assertArrayCapacity(runtime.localTasks, MAX_LOCAL_TASKS_PER_INSTANCE, "legacy shared local tasks");
}

function normalizedStorage(
  source: Record<string, unknown>,
  mode: StorageNormalizationMode = "strict-import",
): Record<string, unknown> {
  if (mode === "strict-import") assertCollectionCapacity(source);
  const blockedSites = normalizeBackupBlockedSites(source, mode);
  const settings = normalizeStartPageSettings(source[START_PAGE_SETTINGS_KEY]);
  const runtime = normalizeRuntimeState(
    source[START_PAGE_RUNTIME_KEY],
    settings,
    source[LEGACY_INSTANCE_RUNTIME_KEY],
  );
  const locale = normalizeLocale(source.localeOverride);
  const storage: Record<string, unknown> = {
    blockedSites,
    lastBlockedUrls: normalizeBackupLastBlockedUrls(source.lastBlockedUrls, blockedSites, mode),
    [START_PAGE_SETTINGS_KEY]: settings,
    [START_PAGE_RUNTIME_KEY]: runtime,
    startPageOnboarding: normalizeOnboarding(source.startPageOnboarding),
  };
  if (Object.hasOwn(source,SCHEDULE_KEY)) {
    const schedules=normalizeSchedules(source[SCHEDULE_KEY],blockedSites,mode==="strict-import");
    if(Object.keys(schedules).length)storage[SCHEDULE_KEY]=schedules;
  }
  if (Object.prototype.hasOwnProperty.call(source, FOCUS_STATS_KEY)) {
    storage[FOCUS_STATS_KEY] = normalizeFocusStats(source[FOCUS_STATS_KEY]);
  }
  if (locale) storage.localeOverride = locale;
  return storage;
}

function currentSchema(storage: Record<string, unknown>, exportedAt: string, snapshotId: string): BackupBundle {
  return {
    app: "Start Tab",
    version: BACKUP_VERSION,
    exportedAt,
    snapshotId,
    complete: true,
    schema: { version: BACKUP_VERSION, storageKeys: STORAGE_KEYS.filter(key=>key!==SCHEDULE_KEY||Object.hasOwn(storage,key)) },
    storage,
  };
}

/** Do not convert a truncated or unrelated payload into a destructive
 * default-state restore. Legacy partial backups are still accepted when
 * they contain actual recognized data; absent optional fields stay valid. */
function assertBackupPayload(storage: Record<string, unknown>): void {
  const arrayKeys = ["blockedSites", LEGACY_BLOCKED_SITES_KEY];
  const objectKeys = [START_PAGE_SETTINGS_KEY, START_PAGE_RUNTIME_KEY, LEGACY_INSTANCE_RUNTIME_KEY, FOCUS_STATS_KEY];
  if (![...arrayKeys, ...objectKeys].some((key) => Object.hasOwn(storage, key))) {
    throw new Error("Start Tab backup contains no recognized data sections");
  }
  for (const key of arrayKeys) {
    if (Object.hasOwn(storage, key) && !Array.isArray(storage[key])) {
      throw new Error(`Invalid Start Tab backup section: ${key}`);
    }
    if (Array.isArray(storage[key]) && !(storage[key] as unknown[]).every((item) => typeof item === "string")) {
      throw new Error(`Invalid Start Tab backup section: ${key}`);
    }
  }
  for (const key of objectKeys) {
    if (Object.hasOwn(storage, key) && !isRecord(storage[key])) {
      throw new Error(`Invalid Start Tab backup section: ${key}`);
    }
  }

  // Known collections are not interchangeable with scalar values. Reject
  // damaged present containers before a normalizer turns them into defaults
  // or empty dictionaries. Missing fields still support legacy migration.
  const requireShape = (parent: Record<string, unknown>, key: string, path: string, check: (value: unknown) => boolean): void => {
    if (Object.hasOwn(parent, key) && !check(parent[key])) {
      throw new Error(`Invalid Start Tab backup section: ${path}.${key}`);
    }
  };
  const record = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
  const recordArray = (value: unknown): boolean => Array.isArray(value) && value.every(isRecord);
  const recordValues = (value: unknown, check: (entry: unknown) => boolean): boolean =>
    isRecord(value) && Object.values(value).every(check);
  const settings = record(storage[START_PAGE_SETTINGS_KEY]);
  for (const key of ["layout", "themes", "startTab", "settingsButton", "focusStats"]) {
    requireShape(settings, key, START_PAGE_SETTINGS_KEY, isRecord);
  }
  requireShape(record(settings.layout), "blocks", START_PAGE_SETTINGS_KEY + ".layout", recordArray);
  requireShape(record(settings.themes), "customThemes", START_PAGE_SETTINGS_KEY + ".themes", recordArray);

  const runtime = record(storage[START_PAGE_RUNTIME_KEY]);
  requireShape(runtime, "clocks", START_PAGE_RUNTIME_KEY, (value) => recordValues(value, isRecord));
  requireShape(runtime, "notes", START_PAGE_RUNTIME_KEY, (value) => recordValues(value, (entry) => typeof entry === "string"));
  requireShape(runtime, "tasks", START_PAGE_RUNTIME_KEY, (value) => recordValues(value, recordArray));
  requireShape(runtime, "linkPages", START_PAGE_RUNTIME_KEY, (value) => recordValues(value, (entry) => typeof entry === "number" && Number.isFinite(entry)));
  requireShape(runtime, "localTasks", START_PAGE_RUNTIME_KEY, recordArray);

  const legacy = record(storage[LEGACY_INSTANCE_RUNTIME_KEY]);
  requireShape(legacy, "localTasks", LEGACY_INSTANCE_RUNTIME_KEY, (value) => recordValues(value, recordArray));
  requireShape(legacy, "clocks", LEGACY_INSTANCE_RUNTIME_KEY, (value) => recordValues(value, isRecord));
  requireShape(legacy, "linkPages", LEGACY_INSTANCE_RUNTIME_KEY, (value) => recordValues(value, (entry) => typeof entry === "number" && Number.isFinite(entry)));

  const stats = record(storage[FOCUS_STATS_KEY]);
  requireShape(stats, "totals", FOCUS_STATS_KEY, isRecord);
  requireShape(stats, "byDay", FOCUS_STATS_KEY, (value) => recordValues(value, isRecord));
  requireShape(stats, "byDomain", FOCUS_STATS_KEY, (value) => recordValues(value, isRecord));
  requireShape(stats, "processedClockCompletions", FOCUS_STATS_KEY, isRecord);
}

/** Only marked exports promise completeness. The original v4 exporter
 * listed all supported storage keys even when some were absent; its recovery
 * snapshots could be partial as well. Do not mistake these for truncation.
 * Keep the marker outside the semantic sync checksum's schema/storage fields. */
function assertDeclaredBackupShape(value: BackupLike): void {
  if (value.complete === undefined) return;
  const schema = value.schema;
  if (value.complete !== true || value.version !== BACKUP_VERSION
    || !isRecord(schema) || schema.version !== BACKUP_VERSION || !Array.isArray(schema.storageKeys)
    || !schema.storageKeys.every((key) => typeof key === "string")) {
    throw new Error("Invalid Start Tab backup schema");
  }
  const storage = value.storage;
  if(schema.storageKeys.includes(SCHEDULE_KEY)!==Object.hasOwn(storage,SCHEDULE_KEY))throw new Error("Invalid Start Tab backup section: blockerSchedules");
  const required = ["blockedSites", START_PAGE_SETTINGS_KEY, START_PAGE_RUNTIME_KEY, "lastBlockedUrls", "startPageOnboarding"];
  for (const key of required) {
    if (!schema.storageKeys.includes(key) || !Object.hasOwn(storage, key)) {
      throw new Error(`Invalid Start Tab backup section: missing ${key}`);
    }
  }
  const requireFields = (parent: unknown, fields: readonly string[], path: string): void => {
    if (!isRecord(parent)) throw new Error(`Invalid Start Tab backup section: ${path}`);
    for (const field of fields) {
      if (!Object.hasOwn(parent, field)) throw new Error(`Invalid Start Tab backup section: missing ${path}.${field}`);
    }
  };
  const settings = storage[START_PAGE_SETTINGS_KEY];
  if (!isRecord(settings) || settings.schemaVersion !== START_PAGE_SCHEMA_VERSION) {
    throw new Error(`Invalid Start Tab backup section: ${START_PAGE_SETTINGS_KEY}.schemaVersion`);
  }
  requireFields(settings, ["layout", "themes", "startTab", "settingsButton", "focusStats"], START_PAGE_SETTINGS_KEY);
  requireFields(settings.layout, ["blocks"], START_PAGE_SETTINGS_KEY + ".layout");
  requireFields(settings.startTab, ["enabled"], START_PAGE_SETTINGS_KEY + ".startTab");
  const requireValue = (valid: boolean, path: string): void => {
    if (!valid) throw new Error(`Invalid Start Tab backup section: ${path}`);
  };
  const nonblank = (entry: unknown): entry is string => typeof entry === "string" && entry.trim().length > 0;
  const revision = (entry: unknown): boolean => typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0;
  requireValue(isRecord(settings.startTab) && typeof settings.startTab.enabled === "boolean", START_PAGE_SETTINGS_KEY + ".startTab.enabled");
  // A complete export must not silently drop blocks or substitute
  // default links/search providers for a truncated user collection.
  const blockIds = new Set<string>();
  const singletonTypes = new Set<string>();
  const layout = settings.layout as Record<string, unknown>;
  for (const [index, block] of (layout.blocks as Record<string, unknown>[]).entries()) {
    const path = START_PAGE_SETTINGS_KEY + ".layout.blocks[" + index + "]";
    if (!nonblank(block.id) || !isBlockType(block.type) || !isRecord(block.config)) {
      throw new Error(`Invalid Start Tab backup section: ${path}`);
    }
    requireValue(!blockIds.has(block.id), path + ".id");
    blockIds.add(block.id);
    if (isSingletonBlockType(block.type)) {
      requireValue(!singletonTypes.has(block.type), path + ".type");
      singletonTypes.add(block.type);
    }
    requireValue(block.config.type === block.type, path + ".config.type");
    if (block.type === "links" || block.type === "startPinned" || block.type === "search") {
      const search = block.type === "search";
      const collection = block.config[search ? "providers" : "items"];
      requireValue(Array.isArray(collection) && (!search || collection.length > 0), path + ".config");
      for (const entry of collection as unknown[]) {
        requireValue(isRecord(entry) && typeof entry.id === "string" && nonblank(entry.title)
          && Boolean(search ? safeWebUrlTemplate(entry.urlTemplate) : safeWebUrl(entry.url)), path + ".config");
      }
    }
  }
  requireFields(settings.themes, ["customThemes", "selectedThemeId"], START_PAGE_SETTINGS_KEY + ".themes");
  const runtime = storage[START_PAGE_RUNTIME_KEY];
  if (!isRecord(runtime) || runtime.version !== RUNTIME_SCHEMA_VERSION) {
    throw new Error(`Invalid Start Tab backup section: ${START_PAGE_RUNTIME_KEY}.version`);
  }
  requireFields(runtime, ["clocks", "notes", "tasks", "linkPages"], START_PAGE_RUNTIME_KEY);
  for (const [instanceId, tasks] of Object.entries(runtime.tasks as Record<string, Record<string, unknown>[]>)) {
    const ids = new Set<string>();
    for (const task of tasks) {
      const path = START_PAGE_RUNTIME_KEY + ".tasks." + instanceId;
      if (!nonblank(task.id) || !nonblank(task.title) || typeof task.done !== "boolean"
        || !revision(task.createdAt) || !revision(task.updatedAt) || ids.has(task.id)) {
        throw new Error(`Invalid Start Tab backup section: ${path}`);
      }
      ids.add(task.id);
    }
  }
  if (!isRecord(storage.lastBlockedUrls) || !Object.values(storage.lastBlockedUrls).every(url => typeof url === "string")) {
    throw new Error("Invalid Start Tab backup section: lastBlockedUrls");
  }
  if (!isRecord(storage.startPageOnboarding) || typeof storage.startPageOnboarding.onboarded !== "boolean") {
    throw new Error("Invalid Start Tab backup section: startPageOnboarding");
  }
  // Automatic locale and never-initialized statistics legitimately have
  // no storage key even in a complete export.
  if (Object.hasOwn(storage, "localeOverride") && storage.localeOverride !== "en" && storage.localeOverride !== "ru") {
    throw new Error("Invalid Start Tab backup section: localeOverride");
  }
  const stats = storage[FOCUS_STATS_KEY];
  if (Object.hasOwn(storage, FOCUS_STATS_KEY)) {
    if (!isRecord(stats) || stats.version !== FOCUS_STATS_SCHEMA_VERSION) {
      throw new Error(`Invalid Start Tab backup section: ${FOCUS_STATS_KEY}.version`);
    }
    requireFields(stats, ["totals", "byDay", "byDomain", "processedClockCompletions"], FOCUS_STATS_KEY);
  }
}

export function migrateBackup(value: unknown): BackupBundle {
  if (!isBackupLike(value)) throw new Error("Invalid Start Tab backup file");
  assertSupportedSchemas(value.storage);
  assertBackupPayload(value.storage);
  assertDeclaredBackupShape(value);
  return currentSchema(
    normalizedStorage(value.storage),
    value.exportedAt,
    typeof value.snapshotId === "string" && value.snapshotId ? value.snapshotId : backupId(),
  );
}

async function exportBackupInCurrentTransaction(): Promise<BackupBundle> {
  const snapshot = await chrome.storage.local.get([...SNAPSHOT_KEYS]);
  assertSupportedSchemas(snapshot);
  return currentSchema(normalizedStorage(snapshot, "local-recovery"), new Date().toISOString(), backupId());
}

/** Capture backup content and its conflict-resolution revision from one data-write snapshot. */
export async function exportBackupSnapshot(): Promise<ExportedBackupSnapshot> {
  return withStorageLock("data-write", async () => {
    const bundle = await exportBackupInCurrentTransaction();
    const dataRevisionFallback = backupModifiedAt(bundle);
    const { dataRevision, storedDataRevision } = await readStartTabDataRevisionSnapshot(dataRevisionFallback);
    return { bundle, dataRevision, dataRevisionFallback, storedDataRevision };
  });
}

export async function exportBackup(): Promise<BackupBundle> {
  return (await exportBackupSnapshot()).bundle;
}

function keysAbsentFrom(storage: Record<string, unknown>, keys: readonly string[] = STORAGE_KEYS): string[] {
  return keys.filter((key) => !Object.prototype.hasOwnProperty.call(storage, key));
}

async function restoreStorageSnapshot(snapshot: Record<string, unknown>): Promise<void> {
  const absent = keysAbsentFrom(snapshot, ROLLBACK_KEYS);
  const effects: Array<() => Promise<void>> = [];
  if (Object.keys(snapshot).length > 0) effects.push(() => chrome.storage.local.set(snapshot));
  if (absent.length > 0) effects.push(() => chrome.storage.local.remove(absent));
  await runIndependentEffects(effects, "Backup storage rollback was incomplete");
}

export async function importBackup(value: unknown, options: BackupImportOptions = {}): Promise<BackupImportReport> {
  if (!isBackupLike(value)) throw new Error("Invalid Start Tab backup file");
  const migrated = migrateBackup(value);

  return withStorageLock("data-write", async () => {
    if (typeof options.expectedCurrentDataRevision === "number") {
      await assertStartTabDataRevisionUnchanged(
        options.expectedCurrentDataRevision,
        options.expectedCurrentDataRevisionFallback ?? 0,
        options.revisionConflictMessage,
        options.expectedCurrentStoredDataRevision,
      );
    }
    const current = await chrome.storage.local.get([...ROLLBACK_KEYS]);
    assertSupportedSchemas(current);
    const currentRules = await readDynamicRulesSnapshot();
    const currentAlarms = await readClockAlarmSnapshot();
    const recovery = currentSchema(normalizedStorage(current, "local-recovery"), new Date().toISOString(), backupId());
    const restored = restampRestoredState(
      migrated.storage[START_PAGE_SETTINGS_KEY] as StartPageSettings,
      migrated.storage[START_PAGE_RUNTIME_KEY] as StartPageRuntimeState,
      recovery.storage[START_PAGE_SETTINGS_KEY] as StartPageSettings,
      recovery.storage[START_PAGE_RUNTIME_KEY] as StartPageRuntimeState,
      current[DATA_REVISION_KEY],
    );
    const next: Record<string, unknown> = {
      ...migrated.storage,
      [START_PAGE_SETTINGS_KEY]: restored.settings,
      [START_PAGE_RUNTIME_KEY]: restored.runtime,
    };
    const removals = keysAbsentFrom(next, SNAPSHOT_KEYS);
    try {
      await chrome.storage.local.set({ [PRE_IMPORT_BACKUP_KEY]: recovery });
      await chrome.storage.local.set(next);
      if (removals.length > 0) await chrome.storage.local.remove(removals);
      await syncRulesInCurrentTransaction();
      await reconcileClockAlarmsForRuntime(next[START_PAGE_RUNTIME_KEY] as ReturnType<typeof normalizeRuntimeState>);
      await markStartTabDataChanged(Math.max(restored.revision, options.dataRevisionAt ?? restored.revision));
      if (options.syncBaseline) {
        await chrome.storage.local.set({ [LOCAL_SYNC_META_KEY]: options.syncBaseline });
      }
      if(!chrome.extension?.inIncognitoContext){
        const before=normalizeBlockedSites(current.blockedSites),after=normalizeBlockedSites(next.blockedSites);
        const changes=[...after.filter(site=>!before.includes(site)).map(site=>eventFor(site,"added","restore")),
          ...before.filter(site=>!after.includes(site)).map(site=>eventFor(site,"removed","restore"))];
        if(changes.length)await chrome.storage.local.set({[HISTORY_KEY]:appendHistory(current[HISTORY_KEY],changes)});
      }
    } catch (error) {
      try {
        await runIndependentEffects([
          () => restoreStorageSnapshot(current),
          () => restoreDynamicRulesSnapshot(currentRules),
          () => restoreClockAlarmSnapshot(currentAlarms),
        ], "Backup storage, DNR, and alarm rollback was incomplete");
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Backup import failed and rollback was incomplete");
      }
      throw error;
    }

    return {
      sourceVersion: value.version,
      targetVersion: BACKUP_VERSION,
      migrated: value.version !== BACKUP_VERSION,
      importedKeys: Object.keys(next),
    };
  });
}

/**
 * Capture local revision before an asynchronous backup read, then atomically
 * reject the import if another extension context changes data while that read
 * is in flight. This is used by file and recovery restores after confirmation.
 */
export async function importBackupAfterRead(
  readBackup: () => Promise<unknown>,
  revisionConflictMessage = "Start Tab data changed while the backup was being read; retry the restore",
): Promise<BackupImportReport> {
  const localBeforeRead = await exportBackupSnapshot();
  const value = await readBackup();
  return importBackup(value, {
    expectedCurrentDataRevision: localBeforeRead.dataRevision,
    expectedCurrentDataRevisionFallback: localBeforeRead.dataRevisionFallback,
    expectedCurrentStoredDataRevision: localBeforeRead.storedDataRevision,
    revisionConflictMessage,
  });
}

export async function restorePreImportBackup(): Promise<void> {
  await importBackupAfterRead(async () => {
    const items = await chrome.storage.local.get(PRE_IMPORT_BACKUP_KEY);
    const backup = items[PRE_IMPORT_BACKUP_KEY];
    if (!backup) throw new Error("No pre-import recovery backup is available");
    return backup;
  }, "Start Tab data changed while the recovery backup was being read; retry the restore");
}

export function backupModifiedAt(bundle: BackupBundle): number {
  const settings = isRecord(bundle.storage[START_PAGE_SETTINGS_KEY]) ? bundle.storage[START_PAGE_SETTINGS_KEY] : {};
  const runtime = isRecord(bundle.storage[START_PAGE_RUNTIME_KEY]) ? bundle.storage[START_PAGE_RUNTIME_KEY] : {};
  return Math.max(
    typeof settings.updatedAt === "number" ? settings.updatedAt : 0,
    typeof runtime.updatedAt === "number" ? runtime.updatedAt : 0,
  );
}

export function backupFileName(date = new Date()): string {
  return `start-tab-backup-${date.toISOString().slice(0, 10)}.json`;
}
