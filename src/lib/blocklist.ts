// Shared blocklist persistence and the declarativeNetRequest rules that enforce it.

import { commitStorageMutationWithRevision, DATA_REVISION_KEY, markStartTabDataChanged } from "./data-revision.js";
import { cloneDictionary, createDictionary, ownValue } from "./dictionary.js";
import { runIndependentEffects } from "./independent-effects.js";
import { sendMessage } from "./messages.js";
import { MAX_BLOCKED_SITES } from "./platform-limits.js";
import { withStorageLock } from "./storage-lock.js";
import { activeScheduledSites, normalizeSchedules, parseSchedule, SCHEDULE_KEY, type SiteSchedule } from "./blocker-schedule.js";
import { appendHistory, eventFor, HISTORY_KEY, HISTORY_PAGE_STATS_KEY } from "./blocker-history.js";

const STORAGE_KEY = "blockedSites";
const LEGACY_STORAGE_KEY = "blocked";
const LAST_BLOCKED_URLS_KEY = "lastBlockedUrls";
let migrationPromise: Promise<void> | undefined;
let mutationJob: Promise<void> = Promise.resolve();

function runMutation<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutationJob.catch(() => undefined).then(() => withStorageLock("data-write", operation));
  mutationJob = next.then(() => undefined, () => undefined);
  return next;
}

function isPageContext(): boolean {
  return typeof document !== "undefined";
}

export const BLOCKED_PAGE = "blocked.html";

const BLOCKLIST_RULE_OWNER_VALUE = "start-tab-blocklist-v1";
const MAX_DNR_RECONCILE_ATTEMPTS = 4;

class DynamicRuleCollisionError extends Error {
  constructor(readonly ruleId: number, message: string) {
    super(message);
    this.name = "DynamicRuleCollisionError";
  }
}

export function normalizeHost(host: string): string {
  // Apply the existing www-alias policy once, to a fixed point. Every
  // storage, backup and rule boundary must resolve the same hostname.
  return host.trim().replace(/\.$/, "").replace(/^(?:www\.)+/i, "").toLowerCase();
}

function normalizeHostCandidate(host: string): string | null {
  const candidate = normalizeHost(host);
  if (!candidate) return null;
  // URL accepts opaque DNS-like hosts such as "*.example.com" and
  // "example..com". DNR requestDomains expects literal ASCII domains,
  // not wildcard patterns or empty labels.
  if (!/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(candidate)) return null;
  return candidate;
}

export function hostFromUrl(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") return null;
    return normalizeHostCandidate(hostname);
  } catch {
    return null;
  }
}

function normalizeStoredHost(value: string): string | null {
  const trimmed = value.trim();
  const fromUrl = hostFromUrl(trimmed);
  if (fromUrl) return fromUrl;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) return null;
  const rawHost = trimmed.replace(/\/.*$/, "");
  // Bare host input must not be silently reinterpreted as userinfo.
  if (rawHost.includes("@") || rawHost.includes("\\")) return null;
  return hostFromUrl(`https://${rawHost}/`);
}

function normalizeSites(sites: string[]): string[] {
  return [...new Set(sites.map(normalizeStoredHost))]
    .filter((site): site is string => Boolean(site))
    .sort();
}

export function normalizeBlockedSites(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return normalizeSites(value.filter((site): site is string => typeof site === "string"));
}

export function assertBlockedSiteCapacity(sites: readonly string[]): void {
  if (sites.length > MAX_BLOCKED_SITES) {
    throw new Error(`Start Tab supports at most ${MAX_BLOCKED_SITES} blocked sites because each redirect uses one Chrome dynamic rule`);
  }
}

export function normalizeLastBlockedUrls(value: unknown): Record<string, string> {
  const normalized = createDictionary<string>();
  if (!value || typeof value !== "object" || Array.isArray(value)) return normalized;
  for (const [host, url] of Object.entries(value)) {
    if (typeof url !== "string") continue;
    const normalizedHost = normalizeStoredHost(host);
    if (!normalizedHost) continue;
    const urlHost = hostFromUrl(url);
    if (!urlHost || !hostMatchesBlockedSite(urlHost, normalizedHost)) continue;
    normalized[normalizedHost] = url;
  }
  return normalized;
}

function lastBlockedUrlsForSites(
  urls: Record<string, string>,
  sites: readonly string[],
): Record<string, string> {
  const filtered = createDictionary<string>();
  for (const site of sites) {
    const url = ownValue(urls, site);
    if (url !== undefined) filtered[site] = url;
  }
  return filtered;
}

function requireHost(host: string): string {
  const normalized = normalizeStoredHost(host);
  if (!normalized) throw new Error("Invalid host");
  return normalized;
}

function hostMatchesBlockedSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

/** Prefer the most-specific suffix when parent and child domains are both blocked. */
function matchingBlockedSite(host: string, sites: readonly string[]): string | null {
  let match: string | null = null;
  for (const site of sites) {
    if (!hostMatchesBlockedSite(host, site)) continue;
    // Distinct suffixes of the same host cannot share a length.
    if (match === null || site.length > match.length) {
      match = site;
    }
  }
  return match;
}

function storedSitesEqual(raw: unknown, expected: readonly string[]): boolean {
  return Array.isArray(raw)
    && raw.length === expected.length
    && raw.every((site, index) => site === expected[index]);
}

function storedLastBlockedUrlsEqual(snapshot: Record<string, unknown>, expected: Record<string, string> | null): boolean {
  const expectedEntries = expected === null ? [] : Object.entries(expected);
  if (expectedEntries.length === 0) {
    return !Object.prototype.hasOwnProperty.call(snapshot, LAST_BLOCKED_URLS_KEY);
  }
  const raw = snapshot[LAST_BLOCKED_URLS_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rawRecord = raw as Record<string, unknown>;
  const rawEntries = Object.entries(rawRecord);
  return rawEntries.length === expectedEntries.length
    && expectedEntries.every(([host, url]) => Object.prototype.hasOwnProperty.call(rawRecord, host) && rawRecord[host] === url);
}

interface LastBlockedUrlSnapshot {
  snapshot: Record<string, unknown>;
  urls: Record<string, string>;
}

async function readLastBlockedUrlSnapshot(): Promise<LastBlockedUrlSnapshot> {
  const snapshot = await chrome.storage.local.get(LAST_BLOCKED_URLS_KEY) as Record<string, unknown>;
  return { snapshot, urls: normalizeLastBlockedUrls(snapshot[LAST_BLOCKED_URLS_KEY]) };
}

async function writeCanonicalLastBlockedUrls(urls: Record<string, string>): Promise<void> {
  if (Object.keys(urls).length === 0) {
    await chrome.storage.local.remove(LAST_BLOCKED_URLS_KEY);
    return;
  }
  await chrome.storage.local.set({ [LAST_BLOCKED_URLS_KEY]: urls });
}

/** Coherent Options read: schedule/history never expose an uncommitted DNR mutation. */
export async function getBlockerViewSnapshot():Promise<{sites:string[];schedules:ReturnType<typeof normalizeSchedules>;history:unknown;showPageStats:boolean;privateContext:boolean}> {
  await migrateLegacyStorage();
  return withStorageLock("data-write",async()=>{
    const privateContext=chrome.extension?.inIncognitoContext===true;
    const raw=await chrome.storage.local.get(privateContext?[STORAGE_KEY,SCHEDULE_KEY]:[STORAGE_KEY,SCHEDULE_KEY,HISTORY_KEY,HISTORY_PAGE_STATS_KEY]);
    const sites=normalizeBlockedSites(raw[STORAGE_KEY]);
    return {sites,schedules:normalizeSchedules(raw[SCHEDULE_KEY],sites),history:privateContext?undefined:raw[HISTORY_KEY],
      showPageStats:!privateContext&&raw[HISTORY_PAGE_STATS_KEY]===true,privateContext};
  });
}

export async function getBlockedSites(): Promise<string[]> {
  await migrateLegacyStorage();
  // A blocklist mutation publishes storage before DNR and its revision.
  // UI readers must wait for that entire transaction to commit or roll back.
  return withStorageLock("data-write", readBlockedSites);
}

async function readBlockedSites(): Promise<string[]> {
  const items = await chrome.storage.local.get(STORAGE_KEY);
  return normalizeBlockedSites(items[STORAGE_KEY]);
}

export async function migrateLegacyStorage(): Promise<void> {
  if (migrationPromise) {
    await migrationPromise;
    return;
  }

  const migration = withStorageLock("data-write", async () => {
    const items = await chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]);
    if (!Object.prototype.hasOwnProperty.call(items, LEGACY_STORAGE_KEY)) return;

    const current = Array.isArray(items[STORAGE_KEY]) ? (items[STORAGE_KEY] as string[]) : [];
    const legacy = Array.isArray(items[LEGACY_STORAGE_KEY]) ? (items[LEGACY_STORAGE_KEY] as string[]) : [];
    const normalized = normalizeBlockedSites([...current, ...legacy]);
    assertBlockedSiteCapacity(normalized);
    await commitStorageMutationWithRevision(
      [STORAGE_KEY, LEGACY_STORAGE_KEY],
      async () => {
        if (!storedSitesEqual(items[STORAGE_KEY], normalized)) {
          await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
        }
        await chrome.storage.local.remove(LEGACY_STORAGE_KEY);
      },
    );
  });

  migrationPromise = migration;
  try {
    await migration;
  } finally {
    if (migrationPromise === migration) migrationPromise = undefined;
  }
}

async function getLastBlockedUrls(): Promise<Record<string, string>> {
  return (await readLastBlockedUrlSnapshot()).urls;
}

export async function replaceBlockedSites(sites: string[]): Promise<string[]> {
  const normalized = normalizeBlockedSites(sites);
  assertBlockedSiteCapacity(normalized);
  if (isPageContext()) {
    await sendMessage({ type: "replace-blocked-sites", sites: normalized });
    return normalized;
  }
  await migrateLegacyStorage();
  return runMutation(() => applyBlocklistMutation(() => ({ sites: normalized, lastBlockedUrls: null }), undefined, "bulk"));
}

async function activeSites(sites: string[]): Promise<string[]> {
  const stored = await chrome.storage.local.get(SCHEDULE_KEY);
  return activeScheduledSites(sites, normalizeSchedules(stored[SCHEDULE_KEY], sites));
}

export async function blockedSiteForUrl(url: string): Promise<string | null> {
  const host = hostFromUrl(url);
  if (!host) return null;
  await migrateLegacyStorage();
  return withStorageLock("data-write",async()=>matchingBlockedSite(host,await activeSites(await readBlockedSites())));
}

export async function configuredBlockedSiteForUrl(url: string): Promise<string | null> {
  const host=hostFromUrl(url);
  return host?matchingBlockedSite(host,await getBlockedSites()):null;
}

export async function isBlocked(url: string): Promise<boolean> {
  return (await blockedSiteForUrl(url)) !== null;
}

/**
 * Remember one blocked navigation and return the exact site selected from the
 * same locked blocklist snapshot. The worker uses this return value for stats,
 * avoiding a second match against possibly changed storage.
 */
export async function rememberBlockedNavigation(url: string, onStaleRule?: (host:string)=>void): Promise<string | null> {
  const urlHost = hostFromUrl(url);
  if (!urlHost) return null;
  await migrateLegacyStorage();
  return withStorageLock("data-write", async () => {
    const sites = await readBlockedSites();
    const host = matchingBlockedSite(urlHost, await activeSites(sites));
    // When a schedule boundary was missed, a still-installed redirect may
    // target an inactive site (or a more-specific inactive child). Preserve
    // the real original URL in the tab registry, not in synced statistics.
    if(onStaleRule){
      const raw=(await chrome.storage.local.get(SCHEDULE_KEY))[SCHEDULE_KEY];
      if(Object.keys(normalizeSchedules(raw,sites)).length){
        const installed=(await readDynamicRulesSnapshot()).map(rule=>parseBlocklistDynamicRule(rule)!.site);
        const installedHost=matchingBlockedSite(urlHost,installed);
        if(installedHost!==host){
          if(installedHost)onStaleRule(installedHost);
          return installedHost;
        }
      }
    }
    if (!host) return null;
    const { snapshot, urls: storedUrls } = await readLastBlockedUrlSnapshot();
    const urls = lastBlockedUrlsForSites(storedUrls, sites);
    if (ownValue(urls, host) === url && storedLastBlockedUrlsEqual(snapshot, urls)) return host;
    urls[host] = url;
    await commitStorageMutationWithRevision(
      [LAST_BLOCKED_URLS_KEY],
      () => writeCanonicalLastBlockedUrls(urls),
    );
    return host;
  });
}

export async function getLastBlockedUrl(host: string): Promise<string | null> {
  const normalized = normalizeStoredHost(host);
  if (!normalized) return null;
  return withStorageLock("data-write", async () => {
    const urls = await getLastBlockedUrls();
    return ownValue(urls, normalized) ?? null;
  });
}

export async function clearLastBlockedUrl(host: string): Promise<void> {
  const normalized = normalizeStoredHost(host);
  if (!normalized) return;
  await migrateLegacyStorage();
  await withStorageLock("data-write", async () => {
    const sites = await readBlockedSites();
    const { snapshot, urls: storedUrls } = await readLastBlockedUrlSnapshot();
    const urls = lastBlockedUrlsForSites(storedUrls, sites);
    const contained = Object.prototype.hasOwnProperty.call(urls, normalized);
    if (contained) delete urls[normalized];
    if (!contained && storedLastBlockedUrlsEqual(snapshot, urls)) return;
    await commitStorageMutationWithRevision(
      [LAST_BLOCKED_URLS_KEY],
      () => writeCanonicalLastBlockedUrls(urls),
    );
  });
}

function rulePriorityForHost(host: string): number {
  // A proper child suffix always contains at least one additional label. Using
  // the complete label depth keeps that ordering strict even for one-label
  // parents such as localhost or a deliberately blocked public suffix.
  return host.split(".").length;
}

function buildRules(
  sites: string[],
  occupiedRuleIds: ReadonlySet<number> = new Set<number>(),
): chrome.declarativeNetRequest.Rule[] {
  const normalized = normalizeBlockedSites(sites);
  assertBlockedSiteCapacity(normalized);
  let nextRuleId = 1;
  return normalized.map((host) => {
    while (occupiedRuleIds.has(nextRuleId)) nextRuleId += 1;
    const id = nextRuleId;
    nextRuleId += 1;
    return {
      id,
      priority: rulePriorityForHost(host),
      action: {
        type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
        redirect: { url: chrome.runtime.getURL(`${BLOCKED_PAGE}?site=${encodeURIComponent(host)}&owner=${BLOCKLIST_RULE_OWNER_VALUE}`) },
      },
      condition: {
        requestDomains: [host],
        resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
      },
    };
  });
}

/** Owned rules have one domain, one resource type and exactly one redirect.
 * Compare that validated shape instead of recursively sorting arbitrary
 * fields. Chrome may reorder rules or properties without changing them. */
function dynamicRulesEqual(
  actual: readonly chrome.declarativeNetRequest.Rule[],
  expected: readonly chrome.declarativeNetRequest.Rule[],
): boolean {
  if (actual.length !== expected.length) return false;
  const normalized = (rules: readonly chrome.declarativeNetRequest.Rule[]) => [...rules]
    .sort((left, right) => left.id - right.id)
    .map((rule) => [rule.id, rule.priority, rule.action.type, rule.action.redirect!.url,
      rule.condition.requestDomains, rule.condition.resourceTypes]);
  return JSON.stringify(normalized(actual)) === JSON.stringify(normalized(expected));
}

interface ParsedBlocklistDynamicRule {
  site: string;
  legacy: boolean;
}

function parseBlocklistDynamicRule(rule: chrome.declarativeNetRequest.Rule): ParsedBlocklistDynamicRule | null {
  const redirect = rule.action.redirect;
  if (rule.action.type !== chrome.declarativeNetRequest.RuleActionType.REDIRECT || typeof redirect?.url !== "string") {
    return null;
  }
  const redirectUrl = redirect.url;
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    return null;
  }
  const blockedUrl = new URL(chrome.runtime.getURL(BLOCKED_PAGE));
  if (url.protocol !== blockedUrl.protocol || url.host !== blockedUrl.host || url.pathname !== blockedUrl.pathname || url.hash) return null;
  const siteValues = url.searchParams.getAll("site");
  if (siteValues.length !== 1) return null;
  const rawSite = siteValues[0]!;
  const normalizedSite = normalizeStoredHost(rawSite);
  // Keep recognizing exact previously owned literal rules even if a newer
  // validator rejects that hostname. Otherwise Clear could strand a rule.
  let legacyInvalidSite = false;
  if (!normalizedSite && rawSite === normalizeHost(rawSite)
    && rawSite.length > 0 && !rawSite.startsWith(".") && !rawSite.endsWith(".")
    && !/[\s/:]/.test(rawSite)) {
    try {
      legacyInvalidSite = new URL(`https://${rawSite}/`).hostname === rawSite;
    } catch { /* Not a literal hostname recognized by the old normalizer. */ }
  }
  const site = normalizedSite ?? (legacyInvalidSite ? rawSite : null);
  if (!site) return null;
  // Older normalization removed only one www label per pass. Explicitly
  // marked rules could therefore contain a noncanonical www-prefixed site
  // that the old ownership parser could not recognize. Recover only the
  // exact historical host shape, never an unmarked lookalike.
  const historicalMarkedSite = rawSite !== site && rawSite.startsWith("www.")
    && rawSite === rawSite.toLowerCase() && /^[a-z0-9_.-]+$/.test(rawSite)
    && !rawSite.includes("..") && !rawSite.endsWith(".");
  if (rawSite !== site && !historicalMarkedSite) return null;

  const actionKeys = Object.keys(rule.action).sort();
  const redirectKeys = Object.keys(redirect).sort();
  if (actionKeys.length !== 2
    || actionKeys[0] !== "redirect"
    || actionKeys[1] !== "type"
    || redirectKeys.length !== 1
    || redirectKeys[0] !== "url"
    || rule.priority !== rulePriorityForHost(rawSite)) {
    return null;
  }

  const requestDomains = rule.condition.requestDomains;
  const resourceTypes = rule.condition.resourceTypes;
  const conditionKeys = Object.keys(rule.condition).sort();
  if (conditionKeys.length !== 2
    || conditionKeys[0] !== "requestDomains"
    || conditionKeys[1] !== "resourceTypes"
    || requestDomains?.length !== 1
    || requestDomains[0] !== rawSite
    || resourceTypes?.length !== 1
    || resourceTypes[0] !== chrome.declarativeNetRequest.ResourceType.MAIN_FRAME) {
    return null;
  }

  let parameterCount = 0;
  url.searchParams.forEach(() => { parameterCount += 1; });
  const owners = url.searchParams.getAll("owner");
  const legacyRedirectUrl = chrome.runtime.getURL(`${BLOCKED_PAGE}?site=${encodeURIComponent(site)}`);
  const currentRedirectUrl = chrome.runtime.getURL(`${BLOCKED_PAGE}?site=${encodeURIComponent(rawSite)}&owner=${BLOCKLIST_RULE_OWNER_VALUE}`);
  if (rawSite === site && parameterCount === 1
    && owners.length === 0
    && rule.id >= 1
    && rule.id <= MAX_BLOCKED_SITES
    && redirectUrl === legacyRedirectUrl) {
    return { site, legacy: true };
  }
  if (parameterCount === 2
    && owners.length === 1
    && owners[0] === BLOCKLIST_RULE_OWNER_VALUE
    && redirectUrl === currentRedirectUrl) {
    return { site, legacy: false };
  }
  return null;
}

function isBlocklistDynamicRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return parseBlocklistDynamicRule(rule) !== null;
}

function blocklistDynamicRules(
  rules: readonly chrome.declarativeNetRequest.Rule[],
): chrome.declarativeNetRequest.Rule[] {
  return rules.filter(isBlocklistDynamicRule);
}

function foreignDynamicRules(
  rules: readonly chrome.declarativeNetRequest.Rule[],
): chrome.declarativeNetRequest.Rule[] {
  return rules.filter((rule) => !isBlocklistDynamicRule(rule));
}

export async function readDynamicRulesSnapshot(): Promise<chrome.declarativeNetRequest.Rule[]> {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  return structuredClone(blocklistDynamicRules(rules));
}

const SAFE_DYNAMIC_RULE_ACTIONS = new Set(["allow", "allowAllRequests", "block", "upgradeScheme"]);

interface DynamicRuleLimitSurface {
  MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES?: number;
  MAX_NUMBER_OF_DYNAMIC_RULES?: number;
}

function dynamicRuleLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function isUnsafeDynamicRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return !SAFE_DYNAMIC_RULE_ACTIONS.has(String(rule.action.type));
}

function assertDynamicRuleCapacity(
  foreignRules: readonly chrome.declarativeNetRequest.Rule[],
  rules: readonly chrome.declarativeNetRequest.Rule[],
): void {
  const limits = chrome.declarativeNetRequest as typeof chrome.declarativeNetRequest & DynamicRuleLimitSurface;
  const unsafeLimit = dynamicRuleLimit(limits.MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES, MAX_BLOCKED_SITES);
  const totalLimit = dynamicRuleLimit(limits.MAX_NUMBER_OF_DYNAMIC_RULES, unsafeLimit);
  const finalRules = [...foreignRules, ...rules];
  const unsafeCount = finalRules.filter(isUnsafeDynamicRule).length;
  if (unsafeCount > unsafeLimit) {
    throw new Error(
      `Start Tab blocklist exceeds Chrome's shared unsafe dynamic-rule capacity (${unsafeCount}/${unsafeLimit})`,
    );
  }
  if (finalRules.length > totalLimit) {
    throw new Error(
      `Start Tab blocklist exceeds Chrome's shared dynamic-rule capacity (${finalRules.length}/${totalLimit})`,
    );
  }
}

async function replaceDynamicRulesExact(
  rules: readonly chrome.declarativeNetRequest.Rule[],
  _existing?: readonly chrome.declarativeNetRequest.Rule[],
): Promise<void> {
  const allCurrentRules = await chrome.declarativeNetRequest.getDynamicRules();
  const currentRules = blocklistDynamicRules(allCurrentRules);
  const foreignRules = foreignDynamicRules(allCurrentRules);
  assertDynamicRuleCapacity(foreignRules, rules);
  const foreignRuleIds = new Set(foreignRules.map((rule) => rule.id));
  const collision = rules.find((rule) => foreignRuleIds.has(rule.id));
  if (collision) {
    throw new DynamicRuleCollisionError(
      collision.id,
      `Blocklist DNR rule ID ${collision.id} conflicts with a dynamic rule owned by another Start Tab feature`,
    );
  }
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: currentRules.map((rule) => rule.id),
      addRules: structuredClone([...rules]),
    });
  } catch (error) {
    const latestRules = await chrome.declarativeNetRequest.getDynamicRules();
    const latestForeignIds = new Set(foreignDynamicRules(latestRules).map((rule) => rule.id));
    const latestCollision = rules.find((rule) => latestForeignIds.has(rule.id));
    if (latestCollision) {
      throw new DynamicRuleCollisionError(
        latestCollision.id,
        `Blocklist DNR rule ID ${latestCollision.id} was claimed concurrently by another Start Tab feature`,
      );
    }
    throw error;
  }
}

export async function restoreDynamicRulesSnapshot(
  snapshot: readonly chrome.declarativeNetRequest.Rule[],
): Promise<void> {
  // A rollback may restore only this feature's own validated rules.
  // Never introduce a foreign rule or duplicate ID through a bad snapshot.
  const ids = new Set<number>();
  for (const rule of snapshot) {
    if (!isBlocklistDynamicRule(rule) || ids.has(rule.id)) {
      throw new Error("Invalid blocklist dynamic-rule snapshot");
    }
    ids.add(rule.id);
  }
  const current = await readDynamicRulesSnapshot();
  if (dynamicRulesEqual(current, snapshot)) return;
  await replaceDynamicRulesExact(snapshot, current);
}

async function replaceDynamicRules(
  sites: string[],
  _existing?: readonly chrome.declarativeNetRequest.Rule[],
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const allCurrentRules = await chrome.declarativeNetRequest.getDynamicRules();
    const foreignRules = foreignDynamicRules(allCurrentRules);
    const rules = buildRules(await activeSites(sites), new Set(foreignRules.map((rule) => rule.id)));
    try {
      await replaceDynamicRulesExact(rules, allCurrentRules);
      return;
    } catch (error) {
      if (!(error instanceof DynamicRuleCollisionError)) throw error;
      if (attempt >= MAX_DNR_RECONCILE_ATTEMPTS) throw error;
    }
  }
}

export async function reconcileScheduledRules():Promise<void> {
  await migrateLegacyStorage();
  await runMutation(async()=>{
    const sites=await readBlockedSites();
    const all=await chrome.declarativeNetRequest.getDynamicRules();
    const expected=buildRules(await activeSites(sites),new Set(foreignDynamicRules(all).map(r=>r.id)));
    if(!dynamicRulesEqual(blocklistDynamicRules(all),expected))await replaceDynamicRules(sites,all);
  });
}

export async function syncRulesInCurrentTransaction(): Promise<void> {
  await replaceDynamicRules(await readBlockedSites());
}

export async function syncRules(): Promise<void> {
  await migrateLegacyStorage();
  await runMutation(syncRulesInCurrentTransaction);
}

interface BlocklistMutationState {
  sites: string[];
  lastBlockedUrls: Record<string, string> | null;
}

async function restoreBlocklistStorage(snapshot: Record<string, unknown>): Promise<void> {
  const payload: Record<string, unknown> = {};
  const removals: string[] = [];
  for (const key of [STORAGE_KEY, LAST_BLOCKED_URLS_KEY, DATA_REVISION_KEY, SCHEDULE_KEY, HISTORY_KEY]) {
    if (Object.prototype.hasOwnProperty.call(snapshot, key)) payload[key] = snapshot[key];
    else removals.push(key);
  }
  const effects: Array<() => Promise<void>> = [];
  if (Object.keys(payload).length > 0) effects.push(() => chrome.storage.local.set(payload));
  if (removals.length > 0) effects.push(() => chrome.storage.local.remove(removals));
  await runIndependentEffects(effects, "Blocklist storage rollback was incomplete");
}

async function restoreBlocklistTransaction(
  storageSnapshot: Record<string, unknown>,
  rulesSnapshot: readonly chrome.declarativeNetRequest.Rule[],
): Promise<void> {
  await runIndependentEffects([
    () => restoreBlocklistStorage(storageSnapshot),
    () => restoreDynamicRulesSnapshot(rulesSnapshot),
  ], "Blocklist storage and DNR rollback was incomplete");
}

async function applyBlocklistMutation(
  transform: (current: { sites: string[]; lastBlockedUrls: Record<string, string> }) => BlocklistMutationState,
  assertCurrent?: () => Promise<void>,
  source = "options",
): Promise<string[]> {
  const original = await chrome.storage.local.get([STORAGE_KEY, LAST_BLOCKED_URLS_KEY, DATA_REVISION_KEY, SCHEDULE_KEY, HISTORY_KEY]);
  const originalRules = await readDynamicRulesSnapshot();
  const previousSites = normalizeBlockedSites(original[STORAGE_KEY]);
  const current = { sites: previousSites, lastBlockedUrls: normalizeLastBlockedUrls(original[LAST_BLOCKED_URLS_KEY]) };
  // Run navigation-sensitive preconditions inside the mutation lock and
  // after reading storage/rules, before any change or rollback is needed.
  if (assertCurrent) await assertCurrent();
  const requested = transform({
    sites: structuredClone(current.sites),
    lastBlockedUrls: cloneDictionary(current.lastBlockedUrls),
  });
  const nextSites = normalizeBlockedSites(requested.sites);
  assertBlockedSiteCapacity(nextSites);
  const normalizedUrls = requested.lastBlockedUrls === null ? null : normalizeLastBlockedUrls(requested.lastBlockedUrls);
  const nextUrls = normalizedUrls === null ? null : lastBlockedUrlsForSites(normalizedUrls, nextSites);
  const storageUnchanged = storedSitesEqual(original[STORAGE_KEY], nextSites)
    && storedLastBlockedUrlsEqual(original, nextUrls);
  if (storageUnchanged) {
    const allCurrentRules = await chrome.declarativeNetRequest.getDynamicRules();
    const foreignRules = foreignDynamicRules(allCurrentRules);
    const currentRules = blocklistDynamicRules(allCurrentRules);
    const expectedRules = buildRules(await activeSites(nextSites), new Set(foreignRules.map((rule) => rule.id)));
    if (dynamicRulesEqual(currentRules, expectedRules)) return previousSites;
    try {
      await replaceDynamicRules(nextSites, originalRules);
      return previousSites;
    } catch (error) {
      try {
        await restoreDynamicRulesSnapshot(originalRules);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "DNR repair failed and its prior rule snapshot could not be restored");
      }
      throw error;
    }
  }
  try {
    const schedules = normalizeSchedules(original[SCHEDULE_KEY], nextSites);
    const events = chrome.extension?.inIncognitoContext ? [] : [
      ...nextSites.filter(site => !previousSites.includes(site)).map(site=>eventFor(site,"added",source)),
      ...previousSites.filter(site => !nextSites.includes(site)).map(site=>eventFor(site,"removed",source)),
    ];
    await chrome.storage.local.set({ [STORAGE_KEY]: nextSites,
      ...(Object.hasOwn(original,SCHEDULE_KEY)?{[SCHEDULE_KEY]:schedules}:{}),
      ...(events.length?{[HISTORY_KEY]:appendHistory(original[HISTORY_KEY],events)}:{}) });
    if (nextUrls === null || Object.keys(nextUrls).length === 0) await chrome.storage.local.remove(LAST_BLOCKED_URLS_KEY);
    else await chrome.storage.local.set({ [LAST_BLOCKED_URLS_KEY]: nextUrls });
    await replaceDynamicRules(nextSites, originalRules);
    await markStartTabDataChanged();
    return nextSites;
  } catch (error) {
    try {
      await restoreBlocklistTransaction(original, originalRules);
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Blocklist mutation failed and rollback was incomplete");
    }
    throw error;
  }
}

/** A popup command carries the displayed target host, not just the rule
 * it intends to mutate. Check the most-specific match inside data-write. */
function assertPopupBlockMatch(sites: readonly string[], target: string, expected: string | null): void {
  if (matchingBlockedSite(target, sites) !== expected) {
    throw new Error("Start Tab blocklist changed in another extension context; review the current site before retrying");
  }
}

export async function blockHost(host: string, popupTargetHost?: string): Promise<void> {
  const normalized = requireHost(host);
  const target = popupTargetHost === undefined ? undefined : requireHost(popupTargetHost);
  if (target !== undefined && target !== normalized) throw new Error("Invalid popup block target");
  if (isPageContext()) {
    await sendMessage({ type: "block", host: normalized, ...(target === undefined ? {} : { popupTargetHost: target }) });
    return;
  }
  await migrateLegacyStorage();
  await runMutation(() => applyBlocklistMutation((current) => {
    if (target !== undefined) assertPopupBlockMatch(current.sites, target, null);
    return {
      sites: current.sites.includes(normalized) ? current.sites : [...current.sites, normalized],
      lastBlockedUrls: current.lastBlockedUrls,
    };
  }, undefined, target === undefined ? "options" : "popup"));
}

export async function unblockHost(host: string, assertCurrent?: () => Promise<void>, popupTargetHost?: string): Promise<boolean> {
  const normalized = requireHost(host);
  const target = popupTargetHost === undefined ? undefined : requireHost(popupTargetHost);
  if (target !== undefined && !hostMatchesBlockedSite(target, normalized)) throw new Error("Invalid popup unblock target");
  if (isPageContext()) {
    const ack = await sendMessage({ type: "unblock", host: normalized, ...(target === undefined ? {} : { popupTargetHost: target }) });
    return ack.changed === true;
  }
  await migrateLegacyStorage();
  return runMutation(async () => {
    let changed = false;
    await applyBlocklistMutation((current) => {
      if (target !== undefined) assertPopupBlockMatch(current.sites, target, normalized);
      changed = current.sites.includes(normalized);
      if (changed) delete current.lastBlockedUrls[normalized];
      return {
        sites: changed ? current.sites.filter((site) => site !== normalized) : current.sites,
        lastBlockedUrls: current.lastBlockedUrls,
      };
    }, assertCurrent, assertCurrent ? "delayed" : target === undefined ? "options" : "popup");
    return changed;
  });
}

export async function clearAll(expectedSites?: readonly string[]): Promise<void> {
  const expected = expectedSites === undefined ? undefined : normalizeBlockedSites(expectedSites);
  if (isPageContext()) {
    if (!expected) throw new Error("Clearing the blocklist requires a confirmed site snapshot");
    await sendMessage({ type: "clear", expectedSites: expected });
    return;
  }
  await migrateLegacyStorage();
  await runMutation(() => applyBlocklistMutation((current) => {
    // Validate the user-confirmed snapshot under the same lock as the
    // destructive DNR/storage change. Newly added sites must not be erased.
    if (expected && !storedSitesEqual(current.sites, expected)) {
      throw new Error("Start Tab blocklist changed in another extension context; review it before clearing");
    }
    return { sites: [], lastBlockedUrls: null };
  }, undefined, "bulk"));
}

/** Schedule edits share the blocklist transaction lock and rollback DNR on failure. */
export async function setSiteSchedule(site: string, value: SiteSchedule | null, expected: SiteSchedule | null): Promise<void> {
  const host=requireHost(site);
  const parsed=value===null?null:parseSchedule(value);
  await migrateLegacyStorage();
  await runMutation(async()=>{
    const sites=await readBlockedSites();
    if(!sites.includes(host)) throw new Error("Site no longer exists");
    const snapshot=await chrome.storage.local.get([SCHEDULE_KEY,DATA_REVISION_KEY]);
    const schedules=normalizeSchedules(snapshot[SCHEDULE_KEY],sites);
    if(JSON.stringify(schedules[host]??null)!==JSON.stringify(expected===null?null:parseSchedule(expected))) throw new Error("Schedule changed; reopen the editor");
    const rules=await readDynamicRulesSnapshot();
    if(parsed===null) delete schedules[host]; else schedules[host]=parsed;
    if(JSON.stringify(schedules[host]??null)===JSON.stringify(expected===null?null:parseSchedule(expected)))return;
    try {
      if(Object.keys(schedules).length)await chrome.storage.local.set({[SCHEDULE_KEY]:schedules});
      else await chrome.storage.local.remove(SCHEDULE_KEY);
      await replaceDynamicRules(sites);
      await markStartTabDataChanged();
    } catch(error) {
      await runIndependentEffects([
        ()=>runIndependentEffects([SCHEDULE_KEY,DATA_REVISION_KEY].map(key=>()=>Object.hasOwn(snapshot,key)
          ?chrome.storage.local.set({[key]:snapshot[key]}):chrome.storage.local.remove(key)),"Schedule storage rollback incomplete"),
        ()=>restoreDynamicRulesSnapshot(rules),
      ],"Schedule rollback incomplete");
      throw error;
    }
  });
}
