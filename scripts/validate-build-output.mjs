import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isValidGoogleOAuthClientId } from "./google-oauth-client.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = process.argv[2];
const variant = process.argv[3];
assert.ok(directory, "Build directory argument is required");
assert.ok(variant === "full" || variant === "blocker-only" || variant === "google", "Variant must be full, blocker-only, or google");
const googleEnabled = variant === "google";
const fullLike = variant !== "blocker-only";
const outdir = path.resolve(root, directory);

async function exists(relativePath) {
  try {
    await access(path.join(outdir, relativePath));
    return true;
  } catch {
    return false;
  }
}

const manifest = JSON.parse(await readFile(path.join(outdir, "manifest.json"), "utf8"));
assert.equal(manifest.manifest_version, 3, "Build manifest must remain Manifest V3");
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
assert.equal(manifest.version, packageJson.version, "Build manifest version must match package version");
assert.equal(manifest.background?.service_worker, "service-worker.js", "Service worker output must be wired");
for(const permission of ["webRequest","webNavigation","declarativeNetRequest","alarms","storage"])assert.ok(manifest.permissions?.includes(permission),`${variant} blocker requires ${permission}`);
const configuredGoogleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "";
if (googleEnabled) {
  assert.equal(isValidGoogleOAuthClientId(configuredGoogleClientId), true,
    "Google profile requires a valid non-placeholder Chrome OAuth client ID");
  assert.equal(manifest.oauth2?.client_id, configuredGoogleClientId, "Explicit Google profile must inject the configured OAuth client ID");
  assert.ok(manifest.permissions?.includes("identity"), "Google-enabled builds require the identity permission");
} else {
  assert.equal(manifest.oauth2, undefined, "Default and blocker-only builds must omit OAuth even when the environment contains a client ID");
  assert.equal(manifest.permissions?.includes("identity"), false, "Google-disabled builds must omit the identity permission");
}

for (const file of [
  "service-worker.js",
  "popup.js",
  "popup.html",
  "popup.css",
  "blocked.js",
  "blocked.html",
  "blocked.css",
  "options.js",
  "options.html",
  "options.css",
  "shared-ui.css",
  "_locales/en/messages.json",
  "_locales/ru/messages.json",
  "icons/icon.16.png",
  "icons/icon.48.png",
  "icons/icon.128.png",
  "icons/icon.large.png",
]) {
  assert.equal(await exists(file), true, `${variant} build is missing ${file}`);
}

assert.equal(manifest.permissions?.includes("scripting"),false,"Dictation must not require scripting on installation");
if (fullLike) {
  assert.ok(manifest.optional_permissions?.includes("scripting"),"Full profiles allow explicit ChatGPT confirmation");
  assert.equal(manifest.chrome_url_overrides?.newtab, "newtab.html", "Full profiles must own the new tab page");
  assert.ok(manifest.permissions?.includes("history"), "Full profiles require history for the Recent History block");
  for (const file of ["newtab.js", "newtab.html", "newtab.css", "newtab-gate.js"]) {
    assert.equal(await exists(file), true, `${variant} build is missing ${file}`);
  }
  const newtabSource = await readFile(path.join(outdir, "newtab.js"), "utf8");
  for (const marker of ["complete-clock", "clock-action", "reset-clocks", "runtime-note", "runtime-tasks", "runtime-link-page", "replace-start-page-settings", "reset-stats"]) {
    assert.ok(newtabSource.includes(marker), `newtab.js must delegate ${marker} to the service worker`);
  }
  assert.doesNotMatch(newtabSource, /notifications\.create/, "newtab.js must not create clock notifications");
  assert.ok(newtabSource.includes("Object.create(null)"),
    "newtab.js must consume prototype-free per-instance runtime dictionaries");
  assert.ok(newtabSource.includes("hasOwnProperty.call"),
    "newtab.js must ignore inherited runtime values for user-controlled block IDs");
  const gateSource = await readFile(path.join(outdir, "newtab-gate.js"), "utf8");
  assert.ok(gateSource.includes("open-native-new-tab"), "newtab-gate.js must delegate native-tab creation");
  assert.doesNotMatch(gateSource, /startTabNativeNewTabBypass|chrome:\/\/new-tab-page|chrome-search:\/\/local-ntp/, "newtab-gate.js must not mutate bypass state or navigate tabs directly");
} else {
  assert.equal(manifest.optional_permissions?.includes("scripting")??false,false,"Blocker-only omits dictation scripting permission");
  assert.equal(manifest.chrome_url_overrides, undefined, "Blocker-only build must omit the new-tab override");
  assert.equal(manifest.permissions?.includes("history"), false, "Blocker-only build must omit the unused history permission");
  for (const file of ["newtab.js", "newtab.html", "newtab.css", "newtab-gate.js"]) {
    assert.equal(await exists(file), false, `Blocker-only build must not contain ${file}`);
  }
}

const optionsSource = await readFile(path.join(outdir, "options.js"), "utf8");
assert.match(optionsSource, /Start Tab supports at most \$\{[^}]+\} block instances/,
  "options.js must reject settings above the shared block capacity");
assert.ok(optionsSource.includes("Start Tab backup contains more than"),
  "options.js must reject oversized imported collections before normalization");
assert.ok(optionsSource.includes("Object.create(null)"),
  "options.js must preserve user-keyed backup/settings dictionaries without Object.prototype inheritance");
assert.ok(optionsSource.includes("hasOwnProperty.call"),
  "options.js must use own-property reads for user-controlled dictionary keys");
assert.ok(optionsSource.includes("chrome_url_overrides"),
  "options.js must detect whether the selected build actually contains the Start Tab page");

const serviceWorkerSource = await readFile(path.join(outdir, "service-worker.js"), "utf8");
const blockedSource=await readFile(path.join(outdir,"blocked.js"),"utf8");
const blockedHtml=await readFile(path.join(outdir,"blocked.html"),"utf8");
for(const marker of ["begin-one-time-access","finish-one-time-access","cancel-one-time-access","blocked-history-summary","reconcile-blocked-schedule"]){
  assert.ok(blockedSource.includes(marker),`${variant} blocked page must use ${marker}`);
  assert.ok(serviceWorkerSource.includes(marker),`${variant} worker must support ${marker}`);
}
for(const marker of ["set-site-schedule","clear-blocker-history","set-blocker-page-stats"]){
  assert.ok(optionsSource.includes(marker),`${variant} Options must use ${marker}`);
  assert.ok(serviceWorkerSource.includes(marker),`${variant} worker must support ${marker}`);
}
for(const id of ["accessReason","accessOnce","blockedHistorySummary"])assert.ok(blockedHtml.includes(`id="${id}"`),`${variant} blocked page missing ${id}`);
for(const lang of ["en","ru"]){const catalog=JSON.parse(await readFile(path.join(outdir,"_locales",lang,"messages.json"),"utf8"));
  for(const key of ["scheduleEdit","accessOnce","accessReason","blockerHistory","blockedHistorySummary"])assert.ok(catalog[key]?.message,`${variant}/${lang} missing ${key}`);
}
for (const marker of ["complete-clock", "clock-action", "reset-clocks", "runtime-note", "runtime-tasks", "runtime-link-page", "delete-instance-runtime", "record-unblock", "reset-stats", "replace-blocked-sites", "open-native-new-tab", "reset-start-page", "replace-start-page-settings"]) {
  assert.ok(serviceWorkerSource.includes(marker), `service-worker.js must own ${marker}`);
}
assert.match(serviceWorkerSource, /notifications\.create/, "service-worker.js must own clock notifications");
assert.ok(serviceWorkerSource.includes("Opening the native new tab failed and cleanup of its temporary tab was incomplete"),
  "service-worker.js must include temporary native-tab cleanup");
assert.ok(serviceWorkerSource.includes("Start Tab supports at most"),
  "service-worker.js must enforce the Chrome DNR redirect-rule capacity");
assert.ok(serviceWorkerSource.includes("Clock runtime mutation failed and its storage/alarm rollback was incomplete"),
  "service-worker.js must contain rollback-safe clock/statistics transactions");
assert.ok(serviceWorkerSource.includes("focusSessionsStarted"),
  "service-worker.js must contain Pomodoro start/completion statistics accounting");
assert.ok(serviceWorkerSource.includes("Object.create(null)"),
  "service-worker.js must persist prototype-free runtime/domain dictionaries");
assert.ok(serviceWorkerSource.includes("hasOwnProperty.call"),
  "service-worker.js must ignore inherited values for user-controlled IDs and domains");

for (const file of ["service-worker.js", "popup.js", "blocked.js", "options.js", ...(fullLike ? ["newtab.js"] : [])]) {
  const source = await readFile(path.join(outdir, file), "utf8");
  assert.doesNotMatch(source, /\beval\s*\(/, `${file} must not contain eval`);
  assert.doesNotMatch(source, /\bnew\s+Function\s*\(/, `${file} must not construct code dynamically`);
}

console.log(`${variant} build validation passed`);
