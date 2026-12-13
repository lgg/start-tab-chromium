import { createPortableVoiceControls, createDeviceVoiceOptions } from "./voice-options.js";
import { normalizeVoicePreferences } from "../lib/voice-settings.js";
import { type SiteSchedules } from "../lib/blocker-schedule.js";
import { normalizeHistory, type BlockerHistory } from "../lib/blocker-history.js";
import { scheduleControl, historyView } from "./blocker-tools.js";
import {
  blockHost,
  clearAll,
  getBlockerViewSnapshot,
  unblockHost,
} from "../lib/blocklist.js";
import {
  backupFileName,
  exportBackup,
  importBackupAfterRead,
  restorePreImportBackup,
} from "../lib/backup.js";
import {
  restoreChromeSyncBackup,
  syncChromeSyncBackup,
  uploadChromeSyncBackup,
} from "../lib/chrome-sync.js";
import {
  getFocusStats,
  resetFocusStats,
} from "../lib/focus-stats.js";
import {
  isGoogleIntegrationConfigured,
  restoreDriveBackup,
  uploadDriveBackup,
} from "../lib/google-integration.js";
import {
  loadI18nForPreference,
  setLocalePreference,
  type I18n,
  type LocalePreference,
} from "../lib/i18n.js";
import { jsonContentEqual } from "../lib/json-content.js";
import { themeImageCssUrl } from "../lib/start-page-theme-validation.js";
import { editBlockInstance } from "../lib/block-settings-editor.js";
import { sendMessage } from "../lib/messages.js";
import { MAX_CUSTOM_THEMES, MAX_START_PAGE_BLOCKS } from "../lib/platform-limits.js";
import {
  deleteInstanceRuntime,
  getStartPageViewSnapshot,
  type StartPageRuntimeState,
} from "../lib/start-page-runtime.js";
import {
  BLOCK_DESCRIPTORS,
  blockTitleKey,
  blockUsesDefaultTitle,
  BUILT_IN_THEMES,
  LAYOUT_PRESETS,
  createBlockInstanceDraft,
  canAddBlock,
  cloneSettings,
  createCustomThemeDraft,
  saveNewCustomTheme,
  deleteCustomTheme,
  duplicateBlockInstance,
  duplicateTheme,
  exportCustomTheme,
  getStartPageMigrationReport,
  blockDeletionRequiresDataConfirmation,
  importCustomTheme,
  isSingletonBlockType,
  layoutMatchesPreset,
  layoutReplacementRemovesUserData,
  selectTheme,
  settingsWithLayoutPreset,
  saveNewBlockInstance,
  setBlockEnabled,
  settingsWithRemovedBlock,
  updateBlockInstance,
  updateCustomTheme,
  type BlockInstance,
  type BlockType,
  type LayoutMode,
  type LayoutPresetId,
  type LayoutZone,
  type StartPageSettings,
  type StartPageTheme,
} from "../lib/start-page-settings.js";
import { editTheme } from "../lib/theme-editor.js";
import { OptionsActionGuard } from "./action-guard.js";
import { parseNumberField } from "../lib/form-panel-cache.js";
import { GeneralFormDraft } from "./general-form-draft.js";
import { restoreDeferredSectionAnchor } from "./deferred-section.js";

function requireElement<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing required element: ${id}`);
  return node as T;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text: string, className = "button"): HTMLButtonElement {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}

function textInput(value = "", type: "text" | "number" | "url" = "text"): HTMLInputElement {
  const input = element("input", "input");
  input.type = type;
  input.value = value;
  input.autocomplete = "off";
  return input;
}

function numberInput(value: number, min: number, max: number, step: number | "any" = 1): HTMLInputElement {
  const input = textInput(String(value), "number");
  input.min = String(min);
  input.max = String(max);
  input.step = step === "any" ? "any" : String(step);
  return input;
}

function checkbox(value: boolean): HTMLInputElement {
  const input = element("input", "checkbox");
  input.type = "checkbox";
  input.checked = value;
  return input;
}

function select<T extends string>(value: T, options: Array<[T, string]>): HTMLSelectElement {
  const node = element("select", "select");
  for (const [optionValue, label] of options) {
    const option = element("option", "", label);
    option.value = optionValue;
    option.selected = optionValue === value;
    node.append(option);
  }
  return node;
}

function settingField(label: string, control: HTMLElement, description = ""): HTMLElement {
  const wrapper = element("label", "option-field");
  wrapper.append(element("span", "option-field__label", label), control);
  if (description) wrapper.append(element("span", "option-field__description", description));
  return wrapper;
}

function downloadJson(filename: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readJsonFile(file: File): Promise<unknown> {
  const text = await file.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Invalid JSON");
  }
}

function readNumber(input: HTMLInputElement, fallback: number): number {
  return parseNumberField(input.value, fallback);
}

function confirmDataRestore(): boolean {
  return window.confirm(i18n.t("restoreDataConfirm"));
}

function blockName(block: BlockInstance, i18n: I18n): string {
  return blockUsesDefaultTitle(block) ? i18n.t(blockTitleKey(block.type)) : block.title;
}

const titleNode = requireElement<HTMLElement>("title");
const subtitleNode = requireElement<HTMLElement>("subtitle");
const headerActions = requireElement<HTMLElement>("headerActions");
const nav = requireElement<HTMLElement>("optionsNav");
const sections = requireElement<HTMLElement>("sections");
const status = requireElement<HTMLElement>("status");
const backupImportInput = requireElement<HTMLInputElement>("backupImportInput");
const themeImportInput = requireElement<HTMLInputElement>("themeImportInput");
const startTabPageAvailable = chrome.runtime.getManifest().chrome_url_overrides?.newtab === "newtab.html";

let i18n: I18n & { preference: LocalePreference };
let settings: StartPageSettings;
let runtime: StartPageRuntimeState;
let localePreference: LocalePreference;
let blockedSites: string[];
let schedules: SiteSchedules;
let blockerHistory: BlockerHistory;
let showBlockerPageStats=false;
let blockerPrivateContext=false;
function refreshBlockerTools():void {
  const preserve=Boolean(generalDraft?.state.isDirty(generalDraft.signature()));
  if(document.querySelector(".blocker-editor")&&!window.confirm(i18n.t("discardChangesConfirm")))return;
  void reloadState(preserve).then(()=>render(preserve)).catch(reportUiError);
}
let rendering = false;
let renderGeneration = 0;
const actionGuard = new OptionsActionGuard();
let generalDraft: { state: GeneralFormDraft; signature: () => string; root: HTMLElement } | null = null;
// Unlike a General form, adding a host is independent of other settings.
// Keep its draft across every rebuild, including failed writes and refreshes.
let blockerDraft = "";
let blockerDraftGeneration = 0;
function updateBlockerDraft(value: string): void {
  if (blockerDraft === value) return;
  blockerDraft = value;
  blockerDraftGeneration++;
}

window.addEventListener("beforeunload", (event) => {
  if (!blockerDraft.trim() && !generalDraft?.state.isDirty(generalDraft.signature()) && !document.querySelector(".blocker-editor")) return;
  event.preventDefault();
  event.returnValue = "";
});

function setStatus(message: string, error = false): void {
  status.textContent = message;
  status.dataset.error = String(error);
}

function reportUiError(error: unknown): void {
  setStatus(error instanceof Error ? error.message : String(error), true);
}

function runUiTask(action: () => Promise<unknown>): void {
  void action().catch(reportUiError);
}

function setActionBusy(busy: boolean): void {
  document.body.setAttribute("aria-busy", String(busy));
  headerActions.inert = busy;
  nav.inert = busy;
  sections.inert = busy;
}

function actionFailureText(error: unknown): string {
  if (error instanceof AggregateError) {
    return error.errors.map((item) => item instanceof Error ? item.message : String(item)).join(" · ");
  }
  return error instanceof Error ? error.message : String(error);
}

async function runAction<T>(
  action: () => Promise<T>,
  successMessage: string | ((result: T) => string | null),
  savingGeneral = false,
): Promise<boolean> {
  if (actionGuard.pending) return false;
  if(document.querySelector(".blocker-editor")&&!window.confirm(i18n.t("discardChangesConfirm")))return false;
  if (!actionGuard.needsRefresh && !savingGeneral && generalDraft && !generalDraft.state.mayReplace(
    generalDraft.signature(), () => window.confirm(i18n.t("discardChangesConfirm")),
  )) return false;
  if (!actionGuard.tryStart()) return false;
  setActionBusy(true);
  setStatus(i18n.t("working"));
  try {
    if (actionGuard.needsRefresh) {
      try {
        await reloadState(Boolean(generalDraft?.state.isDirty(generalDraft.signature())));
        render(Boolean(generalDraft?.state.isDirty(generalDraft.signature())));
        actionGuard.markRefreshed();
        setStatus(i18n.t("optionsRefreshedRetry"));
      } catch (error) {
        setStatus(i18n.t("optionsRefreshRequired") + " · " + actionFailureText(error), true);
      }
      return false;
    }
    let result: T;
    try {
      result = await action();
    } catch (error) {
      let failure: unknown = error;
      actionGuard.invalidate();
      try {
        await reloadState(savingGeneral || Boolean(generalDraft?.state.isDirty(generalDraft.signature())));
        // Confirming replacement allowed a successful action to replace the
        // draft; a failed action does not justify losing the user's edits.
        render(savingGeneral || Boolean(generalDraft?.state.isDirty(generalDraft.signature())));
        actionGuard.markRefreshed();
      } catch (refreshError) {
        failure = new AggregateError([error, refreshError], "The action failed and Options could not reload the latest state");
      }
      setStatus(actionFailureText(failure), true);
      return false;
    }
    // A successful mutation must not be reported as failed or replayed
    // merely because the subsequent read/render did not succeed.
    const success = typeof successMessage === "function" ? successMessage(result) : successMessage;
    // A cancelled smart restore committed nothing. Do not replace drafts
    // or announce success when the user declined the destructive action.
    if (success === null) {
      setStatus(i18n.t("syncCancelled"));
      return false;
    }
    actionGuard.invalidate();
    try {
      await reloadState();
      render();
      actionGuard.markRefreshed();
      setStatus(success);
    } catch (error) {
      setStatus([success, i18n.t("optionsSavedRefreshFailed"), actionFailureText(error)].filter(Boolean).join(" · "), true);
    }
    return true;
  } finally {
    actionGuard.finish();
    setActionBusy(false);
  }
}

// A modal owns its draft until the persistence boundary, not merely until
// its local validation succeeds. Keep the actual failure visible inside it.
async function persistEditor<T>(action: () => Promise<T>, success: string): Promise<void> {
  if (!await runAction(action, success)) {
    throw new Error(status.dataset.error === "true" && status.textContent
      ? status.textContent : i18n.t("editorSaveNotCompleted"));
  }
}

function section(id: string, title: string, description: string): { root: HTMLElement; body: HTMLElement } {
  const root = element("section", "option-section");
  root.id = id;
  const header = element("header", "option-section__header");
  header.append(element("h2", "option-section__title", title), element("p", "option-section__description", description));
  const body = element("div", "option-section__body");
  root.append(header, body);
  return { root, body };
}

function actionRow(...nodes: HTMLElement[]): HTMLElement {
  const row = element("div", "action-row");
  row.append(...nodes);
  return row;
}

function renderHeader(): void {
  titleNode.textContent = i18n.t("optionsTitle");
  subtitleNode.textContent = i18n.t("optionsSubtitle");
  document.title = i18n.t("optionsTitle");
  headerActions.replaceChildren();
  if (startTabPageAvailable) {
    const openTab = button(i18n.t("openStartTab"), "button button--secondary");
    openTab.addEventListener("click", () => runUiTask(() => chrome.tabs.create({ url: chrome.runtime.getURL("newtab.html") })));
    headerActions.append(openTab);
  }
  const reset = button(i18n.t("resetStartPage"), "button button--danger");
  reset.addEventListener("click", () => {
    if (!window.confirm(i18n.t("resetStartPageConfirm"))) return;
    void runAction(async () => {
      await sendMessage({ type: "reset-start-page" });
    }, i18n.t("resetComplete"));
  });
  headerActions.append(reset);
}

function renderNavigation(sectionItems: Array<{ id: string; label: string }>): void {
  nav.setAttribute("aria-label", i18n.t("settingsSections"));
  nav.replaceChildren(...sectionItems.map(({ id, label }) => {
    const anchor = element("a", "options-nav__link", label);
    anchor.href = `#${id}`;
    return anchor;
  }));
}

function renderGeneral(): HTMLElement {
  const item = section("general", i18n.t("sectionGeneral"), i18n.t("sectionGeneralDescription"));
  const form = element("form", "option-form");
  const baseSettings = cloneSettings(settings);
  const voiceControls = startTabPageAvailable ? createPortableVoiceControls(i18n, baseSettings.voice) : null;
  const initialVoiceSignature = voiceControls?.signature();
  const baseRuntimeUpdatedAt = runtime.updatedAt;
  const baseLocale = localePreference;
  const startTabEnabled = checkbox(settings.startTab.enabled);
  startTabEnabled.disabled = !startTabPageAvailable;
  const locale = select<LocalePreference>(localePreference, [
    ["auto", i18n.t("localeAuto")],
    ["en", "English"],
    ["ru", "Русский"],
  ]);
  const buttonVisibility = select(settings.settingsButton.visibility, [
    ["always", i18n.t("settingsButtonAlways")],
    ["hover", i18n.t("settingsButtonHover")],
  ]);
  const hoverArea = select(settings.settingsButton.hoverArea, [
    ["top", i18n.t("settingsHoverTop")],
    ["top-right", i18n.t("settingsHoverTopRight")],
    ["right", i18n.t("settingsHoverRight")],
  ]);
  const mode = select<LayoutMode>(settings.layout.mode, [["grid", i18n.t("layoutModeGrid")], ["free", i18n.t("layoutModeFree")]]);
  const zone = select<LayoutZone>(settings.layout.zone, [["contained", i18n.t("layoutZoneContained")], ["full", i18n.t("layoutZoneFull")]]);
  const columns = numberInput(settings.layout.columns, 1, 80, 1);
  const rowHeight = numberInput(settings.layout.rowHeight, 40, 240, "any");
  const gap = numberInput(settings.layout.gap, 0, 60, "any");
  const containedMaxWidth = numberInput(settings.layout.containedMaxWidth, 640, 3840, "any");
  const showTitles = checkbox(settings.layout.showBlockTitles);
  const defaultMinutes = numberInput(settings.focusStats.defaultMinutesPerAvoidedVisit, 0, 1440, "any");
  const dedupeSeconds = numberInput(settings.focusStats.avoidedVisitDedupeSeconds, 1, 604800, 1);
  const activePreset = LAYOUT_PRESETS.find((candidate) =>
    candidate.id === settings.layout.profile && layoutMatchesPreset(settings, candidate.id));
  const preset = select<LayoutPresetId | "custom">(
    activePreset?.id ?? "custom",
    [["custom", i18n.t("layoutPresetCustom")], ...LAYOUT_PRESETS.map((candidate) => [candidate.id, i18n.t(candidate.titleKey)] as [LayoutPresetId, string])],
  );
  preset.addEventListener("change", () => {
    if (preset.value === "custom") return;
    const selected = LAYOUT_PRESETS.find((candidate) => candidate.id === preset.value);
    if (!selected) return;
    mode.value = "grid";
    columns.value = String(selected.columns);
  });
  const markPresetCustomIfGeometryChanged = (): void => {
    if (preset.value === "custom") return;
    const selected = LAYOUT_PRESETS.find((candidate) => candidate.id === preset.value);
    if (!selected || mode.value !== "grid" || readNumber(columns, selected.columns) !== selected.columns) {
      preset.value = "custom";
    }
  };
  mode.addEventListener("change", markPresetCustomIfGeometryChanged);
  columns.addEventListener("input", markPresetCustomIfGeometryChanged);

  form.append(
    settingField(i18n.t("locale"), locale),
    settingField(i18n.t("startTabEnabled"), startTabEnabled, i18n.t("startTabEnabledNote")),
    settingField(i18n.t("settingsButtonVisibility"), buttonVisibility),
    settingField(i18n.t("settingsButtonHoverArea"), hoverArea),
    settingField(i18n.t("layoutMode"), mode),
    settingField(i18n.t("layoutZone"), zone),
    settingField(i18n.t("layoutColumns"), columns),
    settingField(i18n.t("layoutRowHeight"), rowHeight),
    settingField(i18n.t("layoutGap"), gap),
    settingField(i18n.t("containedMaxWidth"), containedMaxWidth),
    settingField(i18n.t("showBlockTitles"), showTitles),
    settingField(i18n.t("layoutPreset"), preset),
    settingField(i18n.t("defaultMinutesPerAvoidedVisit"), defaultMinutes),
    settingField(i18n.t("avoidedVisitDedupeSeconds"), dedupeSeconds),
  );
  if (voiceControls) form.append(voiceControls.root);
  const save = button(i18n.t("saveGeneralSettings"), "button button--primary");
  save.type = "submit";
  const discard = button(i18n.t("cancel"), "button button--secondary");
  const signature = (): string => JSON.stringify([
    startTabEnabled.checked, locale.value, buttonVisibility.value, hoverArea.value, voiceControls?.signature(),
    mode.value, zone.value, columns.value, rowHeight.value, gap.value,
    containedMaxWidth.value, showTitles.checked, preset.value, defaultMinutes.value, dedupeSeconds.value,
  ]);
  const draftState = new GeneralFormDraft(signature());
  generalDraft = { state: draftState, signature, root: item.root };
  const updateDiscard = (): void => { discard.disabled = !draftState.isDirty(signature()); };
  form.addEventListener("input", updateDiscard);
  form.addEventListener("change", updateDiscard);
  discard.addEventListener("click", () => {
    if (actionGuard.pending || !draftState.mayReplace(signature(), () => window.confirm(i18n.t("discardChangesConfirm")))) return;
    // Fetch current state before abandoning the old baseline. If the read
    // fails, the existing controls and unsaved values remain intact.
    void runAction(async () => undefined, "", true);
  });
  updateDiscard();
  form.append(actionRow(discard, save));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    let next = cloneSettings(baseSettings);
    if (preset.value !== "custom" && !layoutMatchesPreset(baseSettings, preset.value as LayoutPresetId)) {
      next = settingsWithLayoutPreset(next, preset.value as LayoutPresetId);
    }
    next.startTab.enabled = startTabPageAvailable ? startTabEnabled.checked : baseSettings.startTab.enabled;
    if (voiceControls && (baseSettings.voice || voiceControls.signature() !== initialVoiceSignature)) next.voice = voiceControls.read();
    next.settingsButton.visibility = buttonVisibility.value as typeof next.settingsButton.visibility;
    next.settingsButton.hoverArea = hoverArea.value as typeof next.settingsButton.hoverArea;
    next.layout.mode = mode.value as LayoutMode;
    next.layout.zone = zone.value as LayoutZone;
    if (next.layout.zone !== baseSettings.layout.zone) {
      next.layout.blocks = next.layout.blocks.map((block) => ({ ...block, zone: next.layout.zone }));
    }
    next.layout.columns = readNumber(columns, next.layout.columns);
    next.layout.rowHeight = readNumber(rowHeight, next.layout.rowHeight);
    next.layout.gap = readNumber(gap, next.layout.gap);
    next.layout.containedMaxWidth = readNumber(containedMaxWidth, next.layout.containedMaxWidth);
    next.layout.showBlockTitles = showTitles.checked;
    if (preset.value !== (activePreset?.id ?? "custom")
      || next.layout.mode !== baseSettings.layout.mode
      || next.layout.columns !== baseSettings.layout.columns) {
      next.layout.profile = preset.value !== "custom"
        && layoutMatchesPreset(next, preset.value as LayoutPresetId)
        ? preset.value
        : "custom";
    }
    next.focusStats.defaultMinutesPerAvoidedVisit = readNumber(defaultMinutes, next.focusStats.defaultMinutesPerAvoidedVisit);
    next.focusStats.avoidedVisitDedupeSeconds = readNumber(dedupeSeconds, next.focusStats.avoidedVisitDedupeSeconds);

    const removesUserData = layoutReplacementRemovesUserData(baseSettings, next, runtime);
    if (removesUserData && !window.confirm(i18n.t("applyPresetWithDataConfirm"))) return;

    void runAction(async () => {
      const localeChanged = locale.value !== baseLocale;
      const preference = locale.value as LocalePreference;
      const settingsChanged = !jsonContentEqual(next, baseSettings);
      if (settingsChanged) {
        await sendMessage({
          type: "replace-start-page-settings",
          settings: next,
          expectedSettingsUpdatedAt: baseSettings.updatedAt,
          expectedRuntimeUpdatedAt: baseRuntimeUpdatedAt,
          ...(localeChanged ? { localeChange: { expected: baseLocale, preference } } : {}),
        });
      }
      if (localeChanged) {
        if (!settingsChanged) await setLocalePreference(preference, baseLocale);
        localePreference = preference;
        draftState.acknowledge(signature());
        // runAction reloads the committed state and matching locale catalog
        // before rebuilding the view. No full-page reload is needed.
      }
      draftState.acknowledge(signature());
    }, i18n.t("settingsSaved"), true);
  });
  item.body.append(form);
  if (startTabPageAvailable) item.body.append(createDeviceVoiceOptions(i18n, {...normalizeVoicePreferences(settings.voice),enabled:settings.startTab.enabled&&normalizeVoicePreferences(settings.voice).enabled}));
  return item.root;
}

function blockActions(block: BlockInstance): HTMLElement {
  const row = element("div", "instance-row");
  const info = element("div", "instance-row__info");
  info.append(
    element("strong", "instance-row__title", blockName(block, i18n)),
    element("span", "instance-row__meta", `${i18n.t(blockTitleKey(block.type))} · ${block.id}`),
    element("span", block.enabled ? "badge badge--active" : "badge", i18n.t(block.enabled ? "enabled" : "disabled")),
  );
  const actions = element("div", "instance-row__actions");
  const edit = button(i18n.t("edit"), "button button--secondary");
  edit.addEventListener("click", () => runUiTask(async () => {
    await editBlockInstance(block, i18n, (edited) =>
      persistEditor(() => updateBlockInstance(block.id, () => edited, block.updatedAt), i18n.t("instanceUpdated")), startTabPageAvailable);
  }));
  const toggle = button(i18n.t(block.enabled ? "disable" : "enable"), "button button--secondary");
  toggle.addEventListener("click", () => void runAction(async () => {
    await setBlockEnabled(block.id, !block.enabled, block.updatedAt);
  }, i18n.t("instanceUpdated")));
  actions.append(edit, toggle);
  if (!isSingletonBlockType(block.type)) {
    const duplicate = button(i18n.t("duplicate"), "button button--secondary");
    duplicate.disabled = settings.layout.blocks.length >= MAX_START_PAGE_BLOCKS;
    if (duplicate.disabled) duplicate.title = i18n.t("blockCapacityReached", { count: MAX_START_PAGE_BLOCKS });
    duplicate.addEventListener("click", () => void runAction(async () => {
      await duplicateBlockInstance(block.id, undefined, block.updatedAt);
    }, i18n.t("instanceDuplicated")));
    actions.append(duplicate);
  }
  const clear = button(i18n.t("clearInstanceData"), "button button--secondary");
  clear.addEventListener("click", () => {
    if (!window.confirm(i18n.t("clearInstanceDataConfirm", { title: blockName(block, i18n) }))) return;
    void runAction(async () => {
      await deleteInstanceRuntime(block.id, block.updatedAt, runtime.updatedAt);
    }, i18n.t("instanceDataCleared"));
  });
  const remove = button(i18n.t("delete"), "button button--danger");
  remove.addEventListener("click", () => {
    const withData = blockDeletionRequiresDataConfirmation(block, runtime);
    const key = withData ? "deleteBlockWithDataConfirm" : "deleteBlockConfirm";
    if (!window.confirm(i18n.t(key, { title: blockName(block, i18n) }))) return;
    void runAction(async () => {
      await sendMessage({
        type: "replace-start-page-settings",
        settings: settingsWithRemovedBlock(settings, block.id),
        expectedSettingsUpdatedAt: settings.updatedAt,
        expectedRuntimeUpdatedAt: runtime.updatedAt,
      });
    }, i18n.t("instanceDeleted"));
  });
  actions.append(clear, remove);
  row.append(info, actions);
  return row;
}

function renderBlocks(): HTMLElement {
  const item = section("blocks", i18n.t("sectionBlocks"), i18n.t("sectionBlocksDescription"));
  const addRow = element("div", "add-instance");
  const available = BLOCK_DESCRIPTORS.filter((descriptor) => canAddBlock(settings, descriptor.type));
  const addSelect = select<BlockType>(available[0]?.type ?? "dateTime", available.map((descriptor) => [descriptor.type, i18n.t(descriptor.titleKey)]));
  const add = button(i18n.t("addBlock"), "button button--primary");
  add.disabled = available.length === 0;
  if (settings.layout.blocks.length >= MAX_START_PAGE_BLOCKS) {
    add.title = i18n.t("blockCapacityReached", { count: MAX_START_PAGE_BLOCKS });
  }
  add.addEventListener("click", () => runUiTask(async () => {
    const created = createBlockInstanceDraft(settings, addSelect.value as BlockType);
    await editBlockInstance(created, i18n, (configured) =>
      persistEditor(() => saveNewBlockInstance(configured), i18n.t("instanceAdded")), startTabPageAvailable);
  }));
  addRow.append(addSelect, add);
  const list = element("div", "instance-list");
  list.append(...[...settings.layout.blocks].sort((left, right) => left.order - right.order).map(blockActions));
  item.body.append(addRow, list);
  return item.root;
}

function themeCard(theme: StartPageTheme): HTMLElement {
  const selected = settings.themes.selectedThemeId === theme.id;
  const themeCapacityReached = settings.themes.customThemes.length >= MAX_CUSTOM_THEMES;
  const card = element("article", selected ? "theme-card theme-card--selected" : "theme-card");
  const preview = element("div", "theme-card__preview");
  preview.style.setProperty("--preview-text", theme.tokens.textPrimary);
  preview.style.setProperty("--preview-card", theme.tokens.cardSurface);
  preview.style.setProperty("--preview-accent", theme.tokens.accent);
  if (theme.background.kind === "solid") preview.style.background = theme.background.color;
  if (theme.background.kind === "gradient") preview.style.background = theme.background.css;
  if (theme.background.kind === "image") {
    preview.style.backgroundImage = themeImageCssUrl(theme.background.url);
    preview.style.backgroundPosition = "center";
    preview.style.backgroundSize = "cover";
  }
  if (theme.background.kind === "effect") preview.style.background = theme.background.baseColor;
  preview.append(element("span", "theme-card__preview-card", theme.name));
  const info = element("div", "theme-card__info");
  info.append(element("strong", "theme-card__title", theme.name), element("span", "badge", i18n.t(theme.builtIn ? "builtInTheme" : "customTheme")));
  const actions = element("div", "theme-card__actions");
  const choose = button(i18n.t(selected ? "selected" : "selectTheme"), selected ? "button button--primary" : "button button--secondary");
  choose.disabled = selected;
  choose.addEventListener("click", () => void runAction(async () => { await selectTheme(theme.id); }, i18n.t("themeSelected")));
  const duplicate = button(i18n.t("duplicate"), "button button--secondary");
  duplicate.disabled = themeCapacityReached;
  duplicate.addEventListener("click", () => void runAction(async () => {
    await duplicateTheme(theme.id, undefined, theme.updatedAt);
  }, i18n.t("themeDuplicated")));
  actions.append(choose, duplicate);
  if (!theme.builtIn) {
    const edit = button(i18n.t("edit"), "button button--secondary");
    edit.addEventListener("click", () => runUiTask(async () => {
      await editTheme(theme, i18n, (edited) =>
        persistEditor(() => updateCustomTheme(edited, theme.updatedAt), i18n.t("themeUpdated")));
    }));
    const exportButton = button(i18n.t("exportTheme"), "button button--secondary");
    exportButton.addEventListener("click", () => downloadJson(`start-tab-theme-${theme.id}.json`, exportCustomTheme(theme)));
    const remove = button(i18n.t("delete"), "button button--danger");
    remove.addEventListener("click", () => {
      if (!window.confirm(i18n.t("deleteThemeConfirm", { name: theme.name }))) return;
      void runAction(async () => {
        await deleteCustomTheme(theme.id, theme.updatedAt);
      }, i18n.t("themeDeleted"));
    });
    actions.append(edit, exportButton, remove);
  }
  card.append(preview, info, actions);
  return card;
}

function renderThemes(): HTMLElement {
  const item = section("themes", i18n.t("sectionThemes"), i18n.t("sectionThemesDescription"));
  const themeCapacityReached = settings.themes.customThemes.length >= MAX_CUSTOM_THEMES;
  const create = button(i18n.t("createTheme"), "button button--primary");
  create.disabled = themeCapacityReached;
  create.addEventListener("click", () => runUiTask(async () => {
    const created = createCustomThemeDraft(settings, i18n.t("newCustomTheme"), settings.themes.selectedThemeId);
    await editTheme(created, i18n, (edited) =>
      persistEditor(() => saveNewCustomTheme(edited), i18n.t("themeUpdated")));
  }));
  const importButton = button(i18n.t("importTheme"), "button button--secondary");
  importButton.disabled = themeCapacityReached;
  importButton.addEventListener("click", () => themeImportInput.click());
  const actions = actionRow(create, importButton);
  if (themeCapacityReached) actions.append(element("span", "block-meta", `${settings.themes.customThemes.length}/${MAX_CUSTOM_THEMES}`));
  const grid = element("div", "theme-grid");
  const themes = [...BUILT_IN_THEMES, ...settings.themes.customThemes];
  grid.append(...themes.map(themeCard));
  item.body.append(actions, grid);
  return item.root;
}

function renderBackup(): HTMLElement {
  const item = section("backup", i18n.t("sectionBackup"), i18n.t("sectionBackupDescription"));
  const local = element("div", "option-card");
  local.append(element("h3", "option-card__title", i18n.t("localBackup")));
  const exportButton = button(i18n.t("exportBackup"), "button button--primary");
  exportButton.addEventListener("click", () => void exportBackup().then((bundle) => downloadJson(backupFileName(), bundle)).catch((error: unknown) => setStatus(String(error), true)));
  const importButton = button(i18n.t("importBackup"), "button button--secondary");
  importButton.addEventListener("click", () => backupImportInput.click());
  const recovery = button(i18n.t("restorePreImportBackup"), "button button--secondary");
  recovery.addEventListener("click", () => {
    if (!confirmDataRestore()) return;
    void runAction(restorePreImportBackup, i18n.t("backupRestored"));
  });
  local.append(actionRow(exportButton, importButton, recovery));

  const browser = element("div", "option-card");
  browser.append(element("h3", "option-card__title", i18n.t("browserSync")), element("p", "option-card__description", i18n.t("browserSyncDescription")));
  const upload = button(i18n.t("syncUpload"), "button button--secondary");
  upload.addEventListener("click", () => void runAction(uploadChromeSyncBackup, i18n.t("syncUploaded")));
  const restore = button(i18n.t("syncRestore"), "button button--secondary");
  restore.addEventListener("click", () => {
    if (!confirmDataRestore()) return;
    void runAction(restoreChromeSyncBackup, i18n.t("syncRestored"));
  });
  const smart = button(i18n.t("syncNow"), "button button--primary");
  smart.addEventListener("click", () => void runAction(() => syncChromeSyncBackup(confirmDataRestore), (result) => result === "cancelled" ? null : i18n.t(
    result === "uploaded" ? "syncUploaded" : result === "restored" ? "syncRestored" : "syncUnchanged",
  )));
  browser.append(actionRow(upload, restore, smart));

  const drive = element("div", "option-card");
  drive.append(element("h3", "option-card__title", i18n.t("googleDrive")), element("p", "option-card__description", isGoogleIntegrationConfigured() ? i18n.t("googleDriveDescription") : i18n.t("googleDriveNotConfigured")));
  const driveUpload = button(i18n.t("driveUpload"), "button button--secondary");
  const driveRestore = button(i18n.t("driveRestore"), "button button--secondary");
  driveUpload.disabled = !isGoogleIntegrationConfigured();
  driveRestore.disabled = !isGoogleIntegrationConfigured();
  driveUpload.addEventListener("click", () => void runAction(uploadDriveBackup, i18n.t("driveUploaded")));
  driveRestore.addEventListener("click", () => {
    if (!confirmDataRestore()) return;
    void runAction(restoreDriveBackup, i18n.t("driveRestored"));
  });
  drive.append(actionRow(driveUpload, driveRestore));
  const cards = element("div", "option-card-grid");
  cards.append(local, browser, drive);
  item.body.append(cards);
  return item.root;
}

function renderBlocker(): HTMLElement {
  const item = section("blocker", i18n.t("sectionBlocker"), i18n.t("sectionBlockerDescription"));
  const form = element("form", "add-site");
  const input = textInput(blockerDraft);
  input.addEventListener("input", () => {
    if (input.isConnected) updateBlockerDraft(input.value);
  });
  input.placeholder = i18n.t("blockSitePlaceholder");
  input.setAttribute("aria-label", i18n.t("blockSitePlaceholder"));
  const add = button(i18n.t("blockSite"), "button button--primary");
  add.type = "submit";
  form.append(input, add);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.isConnected || actionGuard.pending) return;
    updateBlockerDraft(input.value);
    const host = blockerDraft.trim();
    if (!host) return;
    const submittedGeneration = blockerDraftGeneration;
    void runAction(async () => {
      await blockHost(host);
      if (blockerDraftGeneration === submittedGeneration) {
        updateBlockerDraft("");
        input.value = "";
      }
    }, i18n.t("siteBlocked"));
  });
  const list = element("div", "site-list");
  if (blockedSites.length === 0) list.append(element("p", "empty-state", i18n.t("emptyBlocklist")));
  for (const site of blockedSites) {
    const row = element("div", "site-row");
    const remove = button(i18n.t("unblock"), "button button--secondary");
    remove.addEventListener("click", () => void runAction(async () => { await unblockHost(site); }, i18n.t("siteUnblocked")));
    row.append(element("span", "site-row__host", site), scheduleControl(site,schedules[site],i18n,refreshBlockerTools), remove);
    list.append(row);
  }
  const clear = button(i18n.t("clearBlocklist"), "button button--danger");
  clear.disabled = blockedSites.length === 0;
  clear.addEventListener("click", () => {
    const expectedSites = [...blockedSites];
    if (!window.confirm(i18n.t("clearBlocklistConfirm"))) return;
    void runAction(() => clearAll(expectedSites), i18n.t("blocklistCleared"));
  });
  item.body.append(form,list,actionRow(clear));
  if(!blockerPrivateContext)item.body.append(historyView(blockerHistory,i18n,refreshBlockerTools,showBlockerPageStats));
  else item.body.append(element("p","empty-state",i18n.t("historyUnavailablePrivate")));
  return item.root;
}

async function renderStatistics(): Promise<HTMLElement> {
  const strings = i18n;
  const item = section("statistics", strings.t("sectionStatistics"), strings.t("sectionStatisticsDescription"));
  // These independent reads must not hide each other's results. Their
  // failures belong to this section, not the foreground action status.
  const [statsResult, migrationResult] = await Promise.allSettled([
    getFocusStats(), getStartPageMigrationReport(),
  ]);
  if (statsResult.status === "fulfilled") {
    const stats = statsResult.value;
    const grid = element("div", "stats-grid");
    const values: Array<[string, string]> = [
      [strings.t("statsBlockHitsLabel"), String(stats.totals.blockHits)],
      [strings.t("statsAvoidedVisitsLabel"), String(stats.totals.avoidedVisits)],
      [strings.t("statsTimeSavedLabel"), String(Math.round(stats.totals.estimatedMinutesSaved))],
      [strings.t("statsFocusSessionsLabel"), String(stats.totals.focusSessionsCompleted)],
      [strings.t("statsInterruptedLabel"), String(stats.totals.focusSessionsInterrupted)],
      [strings.t("statsFocusMinutesLabel"), String(Math.round(stats.totals.focusTimeMs / 60000))],
      [strings.t("statsUnblocksLabel"), String(stats.totals.unblocksAfterCountdown)],
    ];
    grid.append(...values.map(([label, value]) => {
      const card = element("div", "stat-card");
      card.append(element("span", "stat-card__value", value), element("span", "stat-card__label", label));
      return card;
    }));
    const reset = button(strings.t("resetStatistics"), "button button--danger");
    reset.addEventListener("click", () => {
      if (!window.confirm(strings.t("resetStatisticsConfirm"))) return;
      void runAction(resetFocusStats, strings.t("statisticsReset"));
    });
    item.body.append(grid, actionRow(reset));
  } else {
    const unavailable = element("p", "empty-state", strings.t("statisticsUnavailable"));
    unavailable.title = actionFailureText(statsResult.reason);
    item.body.append(unavailable);
  }
  const migrationCard = element("div", "option-card");
  migrationCard.append(element("h3", "option-card__title", strings.t("migrationStatus")));
  if (migrationResult.status === "fulfilled") {
    const migration = migrationResult.value;
    migrationCard.append(element("p", "option-card__description", migration
      ? strings.t("migrationSummary", { from: migration.fromVersion, to: migration.toVersion, blocks: migration.migratedBlocks, skipped: migration.skippedBlocks })
      : strings.t("migrationNotRequired")));
  } else {
    const unavailable = element("p", "empty-state", strings.t("migrationReportUnavailable"));
    unavailable.title = actionFailureText(migrationResult.reason);
    migrationCard.append(unavailable);
  }
  item.body.append(migrationCard);
  return item.root;
}

async function reloadState(preserveGeneral = false): Promise<void> {
  const { settings: nextSettings, runtime: nextRuntime, localePreference: nextLocale } = await getStartPageViewSnapshot();
  const blockerData=await getBlockerViewSnapshot();
  // Preserve the language of a retained dirty form until it is saved or
  // discarded. The stored preference is still updated for subsequent CAS.
  const nextI18n = !i18n || (!preserveGeneral && i18n.preference !== nextLocale)
    ? await loadI18nForPreference(nextLocale) : i18n;
  // A failed read must not leave half the UI using a new baseline while
  // the remaining controls still belong to the previous snapshot.
  settings = nextSettings;
  runtime = nextRuntime;
  localePreference = nextLocale;
  blockedSites = blockerData.sites;
  schedules=blockerData.schedules;
  blockerHistory=normalizeHistory(blockerData.history);
  showBlockerPageStats=blockerData.showPageStats;
  blockerPrivateContext=blockerData.privateContext;
  i18n = nextI18n;
}

function render(preserveGeneral = false): void {
  if (rendering) return;
  rendering = true;
  try {
  const generation = ++renderGeneration;
  renderHeader();
  const navigationItems = [
    { id: "general", label: i18n.t("sectionGeneral") },
    { id: "blocks", label: i18n.t("sectionBlocks") },
    { id: "themes", label: i18n.t("sectionThemes") },
    { id: "backup", label: i18n.t("sectionBackup") },
    { id: "blocker", label: i18n.t("sectionBlocker") },
    { id: "statistics", label: i18n.t("sectionStatistics") },
  ];
  renderNavigation(navigationItems);
  const general = preserveGeneral && generalDraft ? generalDraft.root : renderGeneral();
  const placeholders = [general, renderBlocks(), renderThemes(), renderBackup(), renderBlocker()];
  sections.replaceChildren(...placeholders);
  void renderStatistics().then((statistics) => {
    if (generation !== renderGeneration) return;
    sections.append(statistics);
    restoreDeferredSectionAnchor(statistics);
  }).catch((error: unknown) => {
    if (generation !== renderGeneration) return;
    const failed = section("statistics", i18n.t("sectionStatistics"), i18n.t("sectionStatisticsDescription"));
    const unavailable = element("p", "empty-state", i18n.t("statisticsUnavailable"));
    unavailable.title = actionFailureText(error);
    failed.body.append(unavailable);
    sections.append(failed.root);
    restoreDeferredSectionAnchor(failed.root);
  });
  } finally {
    rendering = false;
  }
}

backupImportInput.addEventListener("change", () => {
  const file = backupImportInput.files?.[0];
  backupImportInput.value = "";
  if (!file || !confirmDataRestore()) return;
  void runAction(async () => {
    await importBackupAfterRead(
      () => readJsonFile(file),
      "Start Tab data changed while the backup file was being read; retry the import",
    );
  }, i18n.t("backupImported"));
});

themeImportInput.addEventListener("change", () => {
  const file = themeImportInput.files?.[0];
  themeImportInput.value = "";
  if (!file) return;
  void runAction(async () => { await importCustomTheme(await readJsonFile(file)); }, i18n.t("themeImported"));
});

async function init(): Promise<void> {
  await reloadState();
  render();
}

void init().catch((error: unknown) => setStatus(error instanceof Error ? error.message : String(error), true));
