import { normalizeVoicePreferences } from "./voice-settings.js";
import {
  BLOCK_INSTANCE_SCHEMA_VERSION,
  START_PAGE_SCHEMA_VERSION,
  THEME_SCHEMA_VERSION,
  type BlockInstance,
  type BlockType,
  type LayoutMode,
  type LayoutZone,
  type MigrationIssue,
  type MigrationReport,
  type StartPageSettings,
  type ValidationIssue,
  type ValidationResult,
} from "./start-page-types.js";
import {
  BLOCK_DESCRIPTORS,
  DEFAULT_LAYOUT_BLOCKS,
  DEFAULT_SETTINGS,
  blockDescriptor,
  cloneBlocks,
  getBuiltInTheme,
  isSingletonBlockType,
} from "./start-page-defaults.js";
import { normalizeBlockConfig } from "./start-page-block-validation.js";
import { ownValue } from "./dictionary.js";
import { placeGridBlocks } from "./grid-layout.js";
import { MAX_CUSTOM_THEMES, MAX_FREE_GEOMETRY, MAX_GRID_BLOCK_HEIGHT, MAX_GRID_ROW, MAX_START_PAGE_BLOCKS } from "./platform-limits.js";
import { migrateLegacyTheme, normalizeCustomThemes } from "./start-page-theme-validation.js";
import {
  booleanValue,
  finiteInteger,
  finiteNumber,
  isBlockType,
  isRecord,
  normalizeDomainMinutes,
  normalizeEntityId,
  uniqueEntityId,
  oneOf,
  stringValue,
  timestampValue,
  trimmedString,
} from "./start-page-validation-primitives.js";

const LAYOUT_MODES: readonly LayoutMode[] = ["grid", "free"];
const LAYOUT_ZONES: readonly LayoutZone[] = ["contained", "full"];
const SETTINGS_VISIBILITY = ["always", "hover"] as const;
const SETTINGS_HOVER_AREAS = ["top", "top-right", "right"] as const;

function normalizeBlockId(value: unknown, type: BlockType, seen: Set<string>, reserved: ReadonlySet<string>, explicitIds: ReadonlySet<string>): string {
  const base = normalizeEntityId(value, type);
  const explicit = typeof value === "string" && value.trim().length > 0;
  // A missing ID must not take the identity (and runtime data) of a later
  // block with an explicitly supplied ID.
  const occupied = !explicit && explicitIds.has(base) ? new Set([...seen, base]) : seen;
  return uniqueEntityId(base, occupied, reserved);
}

function normalizeBlock(value: unknown, index: number, root: Record<string, unknown>, columns: number, zone: LayoutZone, seenIds: Set<string>, reservedIds: ReadonlySet<string>, explicitIds: ReadonlySet<string>, seenSingletons: Set<BlockType>, issues: ValidationIssue[], migrationIssues: MigrationIssue[]): BlockInstance | null {
  if (!isRecord(value) || !isBlockType(value.type)) {
    migrationIssues.push({ path: `layout.blocks[${index}]`, reason: "Unknown or missing block type" });
    issues.push({ path: `layout.blocks[${index}]`, messageKey: "validationUnknownBlock" });
    return null;
  }
  const type = value.type;
  if (isSingletonBlockType(type) && seenSingletons.has(type)) {
    migrationIssues.push({ path: `layout.blocks[${index}]`, reason: `Duplicate singleton block: ${type}` });
    issues.push({ path: `layout.blocks[${index}]`, messageKey: "validationDuplicateSingleton" });
    return null;
  }
  const descriptor = blockDescriptor(type);
  const id = normalizeBlockId(value.id, type, seenIds, reservedIds, explicitIds);
  const minimumWidth = Math.min(descriptor.minGridWidth, columns);
  const width = finiteInteger(value.width, Math.min(descriptor.defaultGridWidth, columns), minimumWidth, columns);
  const height = finiteInteger(value.height, descriptor.defaultGridHeight, descriptor.minGridHeight, MAX_GRID_BLOCK_HEIGHT);
  const blockZone = oneOf(value.zone, LAYOUT_ZONES, zone);
  const free = isRecord(value.free) ? value.free : {};
  const createdAt = timestampValue(value.createdAt, 0);
  const configValue = isRecord(value.config) ? value.config : undefined;
  const block = {
    schemaVersion: BLOCK_INSTANCE_SCHEMA_VERSION,
    id,
    type,
    title: stringValue(value.title, descriptor.titleKey, 160),
    enabled: booleanValue(value.enabled, true),
    zone: blockZone,
    column: finiteInteger(value.column, 1, 1, Math.max(1, columns - width + 1)),
    row: finiteInteger(value.row, index + 1, 1, MAX_GRID_ROW),
    width,
    height,
    order: finiteInteger(value.order, index, 0, 10000),
    free: {
      x: finiteNumber(free.x, Math.max(0, (finiteInteger(value.column, 1, 1, columns) - 1) * 92), 0, MAX_FREE_GEOMETRY),
      y: finiteNumber(free.y, Math.max(0, (finiteInteger(value.row, index + 1, 1, MAX_GRID_ROW) - 1) * 76), 0, MAX_FREE_GEOMETRY),
      width: finiteNumber(free.width, Math.max(descriptor.minFreeWidth, width * 90), descriptor.minFreeWidth, MAX_FREE_GEOMETRY),
      height: finiteNumber(free.height, Math.max(descriptor.minFreeHeight, height * 72), descriptor.minFreeHeight, MAX_FREE_GEOMETRY),
    },
    config: normalizeBlockConfig(type, configValue, root, `layout.blocks[${index}].config`, issues),
    createdAt,
    updatedAt: timestampValue(value.updatedAt, createdAt),
  } as BlockInstance;
  seenIds.add(id);
  if (isSingletonBlockType(type)) seenSingletons.add(type);
  return block;
}

function normalizeBlocks(value: unknown, root: Record<string, unknown>, columns: number, zone: LayoutZone, mode: LayoutMode, issues: ValidationIssue[], migrationIssues: MigrationIssue[]): BlockInstance[] {
  const source = Array.isArray(value) ? value.slice(0, MAX_START_PAGE_BLOCKS) : cloneBlocks(DEFAULT_LAYOUT_BLOCKS);
  const seenIds = new Set<string>();
  const reservedIds = new Set<string>();
  const explicitIds = new Set<string>();
  const retainedSingletons = new Set<BlockType>();
  // Reserve identities only for blocks that can survive normalization.
  // A discarded duplicate singleton must not displace a valid legacy ID.
  for (const candidate of source) {
    if (!isRecord(candidate) || !isBlockType(candidate.type)) continue;
    if (isSingletonBlockType(candidate.type)) {
      if (retainedSingletons.has(candidate.type)) continue;
      retainedSingletons.add(candidate.type);
    }
    const id = normalizeEntityId(candidate.id, candidate.type);
    reservedIds.add(id);
    if (typeof candidate.id === "string" && candidate.id.trim().length > 0) explicitIds.add(id);
  }
  const seenSingletons = new Set<BlockType>();
  const blocks = source.flatMap((candidate, index) => {
    const block = normalizeBlock(candidate, index, root, columns, zone, seenIds, reservedIds, explicitIds, seenSingletons, issues, migrationIssues);
    return block ? [block] : [];
  }).map((block, order) => ({ ...block, order }));
  return mode === "grid" ? placeGridBlocks(blocks, columns) : blocks;
}

export function normalizeStartPageSettingsWithReport(value: unknown): { settings: StartPageSettings; report: MigrationReport; validation: ValidationIssue[] } {
  if (!isRecord(value)) {
    // Built-in defaults must pass through the same placement/configuration
    // pipeline as imported settings. Otherwise the first restore of a fresh
    // backup can change its content checksum without any user edit.
    const normalized = normalizeStartPageSettingsWithReport(DEFAULT_SETTINGS);
    return { ...normalized, report: { ...normalized.report, fromVersion: 0 } };
  }
  const issues: ValidationIssue[] = [];
  const migrationIssues: MigrationIssue[] = [];
  const rawVersion = typeof value.schemaVersion === "number" && Number.isInteger(value.schemaVersion) ? value.schemaVersion : 1;
  const fromVersion = Math.max(1, rawVersion);
  if (fromVersion > START_PAGE_SCHEMA_VERSION) migrationIssues.push({ path: "schemaVersion", reason: `Unsupported future schema version: ${fromVersion}` });
  const startTab = isRecord(value.startTab) ? value.startTab : {};
  const settingsButton = isRecord(value.settingsButton) ? value.settingsButton : {};
  const focusStats = isRecord(value.focusStats) ? value.focusStats : {};
  const layout = isRecord(value.layout) ? value.layout : {};
  const themes = isRecord(value.themes) ? value.themes : {};
  const columns = finiteInteger(layout.columns, DEFAULT_SETTINGS.layout.columns, 1, 80);
  const zone = oneOf(layout.zone, LAYOUT_ZONES, DEFAULT_SETTINGS.layout.zone);
  const mode = oneOf(layout.mode, LAYOUT_MODES, DEFAULT_SETTINGS.layout.mode);
  const blocks = normalizeBlocks(layout.blocks, value, columns, zone, mode, issues, migrationIssues);
  const customThemes = normalizeCustomThemes(themes.customThemes, issues);
  const migratedLegacyTheme = fromVersion < START_PAGE_SCHEMA_VERSION ? migrateLegacyTheme(value, issues) : null;
  if (migratedLegacyTheme && !customThemes.some((theme) => theme.id === migratedLegacyTheme.id)) {
    // A legacy appearance is an additional custom theme, not an exception
    // to the persisted capacity. Do not evict existing user themes.
    if (customThemes.length < MAX_CUSTOM_THEMES) customThemes.push(migratedLegacyTheme);
    else migrationIssues.push({ path: "appearance", reason: "Legacy theme exceeds custom theme capacity" });
  }
  const requestedThemeId = normalizeEntityId(themes.selectedThemeId, migratedLegacyTheme?.id ?? DEFAULT_SETTINGS.themes.selectedThemeId);
  const selectedThemeId = getBuiltInTheme(requestedThemeId) || customThemes.some((theme) => theme.id === requestedThemeId) ? requestedThemeId : DEFAULT_SETTINGS.themes.selectedThemeId;
  const settings: StartPageSettings = {
    schemaVersion: START_PAGE_SCHEMA_VERSION,
    ...(isRecord(value.voice) ? { voice: normalizeVoicePreferences(value.voice) } : {}),
    updatedAt: timestampValue(value.updatedAt, 0),
    startTab: { enabled: booleanValue(startTab.enabled, DEFAULT_SETTINGS.startTab.enabled) },
    settingsButton: { visibility: oneOf(settingsButton.visibility, SETTINGS_VISIBILITY, DEFAULT_SETTINGS.settingsButton.visibility), hoverArea: oneOf(settingsButton.hoverArea, SETTINGS_HOVER_AREAS, DEFAULT_SETTINGS.settingsButton.hoverArea) },
    focusStats: { defaultMinutesPerAvoidedVisit: finiteNumber(focusStats.defaultMinutesPerAvoidedVisit, DEFAULT_SETTINGS.focusStats.defaultMinutesPerAvoidedVisit, 0, 1440), avoidedVisitDedupeSeconds: finiteInteger(focusStats.avoidedVisitDedupeSeconds, DEFAULT_SETTINGS.focusStats.avoidedVisitDedupeSeconds, 1, 604800), domainMinutes: normalizeDomainMinutes(focusStats.domainMinutes) },
    layout: { columns, rowHeight: finiteNumber(layout.rowHeight, DEFAULT_SETTINGS.layout.rowHeight, 40, 240), gap: finiteNumber(layout.gap, DEFAULT_SETTINGS.layout.gap, 0, 60), profile: trimmedString(layout.profile, DEFAULT_SETTINGS.layout.profile, 100) || "custom", mode, zone, showBlockTitles: booleanValue(layout.showBlockTitles, DEFAULT_SETTINGS.layout.showBlockTitles), containedMaxWidth: finiteNumber(layout.containedMaxWidth, DEFAULT_SETTINGS.layout.containedMaxWidth, 640, 3840), blocks },
    themes: { selectedThemeId, customThemes },
  };
  return { settings, report: { fromVersion, toVersion: START_PAGE_SCHEMA_VERSION, migratedBlocks: blocks.length, skippedBlocks: migrationIssues.filter((issue) => issue.path.startsWith("layout.blocks[")).length, issues: migrationIssues }, validation: issues };
}

export function normalizeStartPageSettings(value: unknown): StartPageSettings {
  return normalizeStartPageSettingsWithReport(value).settings;
}

export function validateStartPageSettings(value: unknown): ValidationResult<StartPageSettings> {
  const result = normalizeStartPageSettingsWithReport(value);
  return { value: result.settings, issues: result.validation };
}

export function hasBlockUserData(block: BlockInstance, runtime: { notes?: Record<string, string>; tasks?: Record<string, unknown[]> }): boolean {
  if (block.type === "links" || block.type === "startPinned") return block.config.items.length > 0;
  if (block.type === "note") return Boolean(ownValue(runtime.notes, block.id)?.trim());
  if (block.type === "localTasks") return (ownValue(runtime.tasks, block.id)?.length ?? 0) > 0;
  return BLOCK_DESCRIPTORS.find((descriptor) => descriptor.type === block.type)?.containsUserData === true;
}

function hasFutureSchemaVersion(value: unknown, supported: number): boolean {
  return isRecord(value) && typeof value.schemaVersion === "number"
    && Number.isInteger(value.schemaVersion) && value.schemaVersion > supported;
}

/** Nested block and theme formats have independent schema versions. A
 * current root version does not authorize rewriting a newer nested payload. */
export function isFutureStartPageSchema(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (hasFutureSchemaVersion(value, START_PAGE_SCHEMA_VERSION)) return true;
  const blocks = isRecord(value.layout) ? value.layout.blocks : undefined;
  if (Array.isArray(blocks) && blocks.some(block => hasFutureSchemaVersion(block, BLOCK_INSTANCE_SCHEMA_VERSION))) return true;
  const themes = isRecord(value.themes) ? value.themes.customThemes : undefined;
  return Array.isArray(themes) && themes.some(theme => hasFutureSchemaVersion(theme, THEME_SCHEMA_VERSION));
}
