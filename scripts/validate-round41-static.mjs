import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const nativeTab = read("src/lib/native-new-tab.ts");
const navigation = read("src/lib/tab-navigation-change.ts");
const worker = read("src/service-worker.ts");
const gate = read("src/newtab/newtab-gate.js");
const popup = read("src/popup/popup.ts");
const popupTarget = read("src/popup/popup-target.ts");
const en = JSON.parse(read("src/_locales/en/round7-messages.json"));
const ru = JSON.parse(read("src/_locales/ru/round7-messages.json"));
const packageJson = JSON.parse(read("package.json"));
const workflow = read(".github/workflows/ci.yml");
const selfHosted = read("scripts/validate-self-hosted-ci.mjs");
const manualQa = read("docs/manual-qa-round41.md");
const audit = read("docs/audit-2026-08-01-round-41.md");

assert.match(nativeTab, /consumedAt\?: number/);
assert.match(nativeTab, /validConsumptionTime\(value\.consumedAt, expiresAt\)/);
assert.match(nativeTab, /const now = Date\.now\(\);[\s\S]*value\.expiresAt <= now[\s\S]*\[NATIVE_NEW_TAB_BYPASS_KEY\]: \{ \.\.\.value, consumedAt: now \}/);
assert.doesNotMatch(nativeTab, /if \(value\.tabId === tabId\) await chrome\.storage\.local\.remove/,
  "A consumed native-tab bypass must remain valid for repeated URL events during its lease");

assert.match(navigation, /typeof changeInfo\.url === "string"/);
assert.match(worker, /changedTabNavigationUrl\(changeInfo\)/);
assert.match(worker, /newTabRedirectGuard\.observe\(tabId, url\)/);
assert.match(worker, /newTabRedirectGuard\.observe\(tab\.id, currentTabNavigationUrl\(tab\)\)/);
assert.match(worker, /chrome\.tabs\.onRemoved\.addListener\(\(tabId\) => newTabRedirectGuard\.cancel\(tabId\)\)/);
assert.match(navigation, /return tab\.pendingUrl \|\| tab\.url/);
assert.match(navigation, /this\.cancel\(tabId\);[\s\S]*if \(!this\.deps\.isEligible\(url\)\) return/);
assert.match(navigation, /if \(!await matchesLiveTab\(\)\) return;[\s\S]*shouldBypass\(tabId\)[\s\S]*isEnabled\(\)[\s\S]*if \(!await matchesLiveTab\(\) \|\| !isCurrent\(\)\) return;[\s\S]*this\.deps\.redirect\(tabId\)/);
assert.match(worker, /async function migrateAndSyncRules\(\)[\s\S]*runIndependentEffects\(\[[\s\S]*getStartPageRuntimeState\(settings\)[\s\S]*reconcileClockAlarms,[\s\S]*await syncRules\(\)/);
assert.match(worker, /if \(!url\) return/);
assert.doesNotMatch(worker, /changeInfo\.url \?\? tab\.url/,
  "Non-navigation tab updates must not re-run the native new-tab fallback");

assert.match(gate, /let catalogLoadGeneration = 0/);
assert.match(gate, /let applyGeneration = 0/);
assert.match(gate, /generation !== catalogLoadGeneration/);
assert.match(gate, /generation !== applyGeneration/);
assert.match(gate, /chrome\.storage\.onChanged\.addListener[\s\S]*if \(await loadGateCatalog\(\)\) await apply\(\)/,
  "The gate change listener must be registered before the initial asynchronous catalog load");
assert.match(gate, /loadGateCatalog\(\)\.then\(\(current\) => current \? apply\(\) : undefined\)/);
assert.match(gate, /if \(pageActive && generation === applyGeneration\) window\.dispatchEvent/);

assert.match(popupTarget, /\): current is PopupTarget/,
  "Popup target comparison must expose non-null narrowing to TypeScript callers");
assert.match(popupTarget, /current\.tabId === expected\.tabId/);
assert.match(popupTarget, /current\.host === expected\.host/);
assert.match(popupTarget, /current\.blockedHost === expected\.blockedHost/);
assert.match(popup, /let actionPending = true/);
assert.match(popup, /let renderGeneration = 0/);
assert.match(popup, /const generation = \+\+renderGeneration/);
assert.match(popup, /const current = await getActiveTarget\(\);[\s\S]*samePopupTarget\(expected, current\)/);
assert.match(popup, /setActionPending\(true\)[\s\S]*finally \{[\s\S]*setActionPending\(false\)/);
assert.match(popup, /i18n\.t\("currentSiteChanged"\)/);
assert.equal(en.currentSiteChanged?.message, "The active tab changed. Review the current site and try again.");
assert.equal(ru.currentSiteChanged?.message, "Активная вкладка изменилась. Проверьте текущий сайт и повторите действие.");

for (const command of ["node scripts/run-round41-fixtures.mjs", "node scripts/validate-round41-static.mjs"]) {
  assert.ok(packageJson.scripts.test.includes(command), `npm test must include ${command}`);
  assert.ok(workflow.includes(command), `CI must include ${command}`);
  assert.ok(selfHosted.includes(command), `Self-hosted contract must include ${command}`);
}
for (const phrase of ["native new tab", "status-only", "locale", "active tab", "block state"]) {
  assert.ok(manualQa.toLowerCase().includes(phrase), `Round 41 manual QA is missing: ${phrase}`);
}
assert.match(audit, /^# .*CI race hardening/m);
assert.deepEqual(audit.match(/^\d+\./gm), ["1.", "2.", "3.", "4."],
  "Round 41 audit defects must be consecutively numbered");
assert.match(audit, /Removed external `actions\/cache` restore\/save steps/,
  "Round 41 audit must document the self-healing CI correction");
for (const phrase of ["267 tracked files", "native-new-tab", "generation", "popup", "self-hosted cleanup ordering", "validation boundary"]) {
  assert.ok(audit.toLowerCase().includes(phrase.toLowerCase()), `Round 41 audit is missing: ${phrase}`);
}

console.log("Round 41 static validation passed");

const blocklist90 = read("src/lib/blocklist.ts");
assert.match(blocklist90, /export async function getBlockedSites[\s\S]*return withStorageLock\("data-write", readBlockedSites\)/);
assert.match(blocklist90, /export async function getLastBlockedUrl[\s\S]*return withStorageLock\("data-write", async \(\) =>/);
assert.match(popup, /await setLocalePreference\(requested, localePreference\)/);
assert.match(popup, /localePreference = loaded\.preference;\s*languageEl\.value = localePreference/);
assert.match(popup, /actionPending = pending \|\| !initialized/);
assert.match(popup, /languageEl\.disabled = actionPending \|\| localeNeedsRefresh/);
assert.match(popup, /popupLanguageSavedRefreshFailed/);
for (const catalog of [en, ru]) {
  assert.ok(catalog.popupLanguageSavedRefreshFailed?.message);
  assert.ok(catalog.popupLanguageRefreshRequired?.message);
}

assert.match(popup, /return readStablePopupTarget\(getActiveTab, configuredBlockedSiteForUrl\)/);
assert.match(popupTarget, /const url = currentTabNavigationUrl\(tab\)/);
assert.match(popupTarget, /const blockedHost = await blockedSiteForUrl\(initial\.url\);\s*const current = tabTarget\(await readTab\(\)\)/);
assert.match(popup, /const tab = await chrome\.tabs\.get\(target\.tabId\);\s*if \(!mayReloadPopupTarget\(target, tab\)\) return;\s*await chrome\.tabs\.reload\(target\.tabId\)/);

const registry103 = read("src/lib/blocked-navigation.ts");
assert.match(registry103, /await this\.persist\(tabId, null\);\s*const host = await resolveHost\(url\)/);
assert.match(registry103, /this\.unsaved\.has\(tabId\)/);
assert.match(registry103, /await this\.storage\(\)\.set\(\{ \[key\]: null \}\)/);

assert.match(popup, /async function sendAction[\s\S]*catch \(error\) \{[\s\S]*showError\(error\)/);
assert.match(popup, /const result = await settlePopupAction\([\s\S]*"refreshError" in result[\s\S]*blocklistNeedsRefresh = true/);
assert.match(popup, /clearEl\.disabled = actionPending \|\| blocklistNeedsRefresh/);
for (const catalog of [en, ru]) {
  assert.ok(catalog.popupBlocklistSavedRefreshFailed?.message);
  assert.ok(catalog.popupBlocklistRefreshRequired?.message);
}

assert.match(worker, /case "blocked-original-url": \{[\s\S]*await readBlockedDestinationForSender\(/);
assert.match(registry103, /sender\.frameId !== 0/);
assert.match(registry103, /sites\.length === 1 && sites\[0\] === host/);
assert.match(registry103, /if \(!await isCurrent\(\)\) return null;\s*const destination = await lookup\(id, host\);\s*return destination && await isCurrent\(\) \? destination : null/);

assert.match(worker, /chrome\.webNavigation\.getFrame\(\{ tabId: id, frameId: 0 \}\)/);
assert.match(registry103, /frame\?\.documentId === sender\.documentId/);

assert.match(worker, /case "unblock": \{[\s\S]*?isCurrentBlockedPageSender\([\s\S]*?await unblockHost\(message\.host, assertCurrent, message\.popupTargetHost\)/);
assert.match(blocklist90, /async function applyBlocklistMutation\([\s\S]*?const originalRules = await readDynamicRulesSnapshot\(\);[\s\S]*?if \(assertCurrent\) await assertCurrent\(\);\s*const requested = transform\(/);
assert.match(blocklist90, /export async function unblockHost[\s\S]*?return runMutation\(async \(\) => \{[\s\S]*?\}, assertCurrent, assertCurrent \? "delayed" : target === undefined \? "options" : "popup"\);/);
