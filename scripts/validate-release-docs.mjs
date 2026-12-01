import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFile(path.join(root, relativePath), "utf8");
const scope = process.argv[2] ?? "all";
const scopes = new Set(["all", "build-cleanup", "oauth", "documentation", "ci"]);
if (!scopes.has(scope)) throw new Error(`Unknown release validation scope: ${scope}`);
const selected = (name) => scope === "all" || scope === name;

const [
  packageSource,
  lockSource,
  manifestSource,
  readme,
  releaseNotes,
  legacyReleaseNotes,
  deployment,
  currentDeployment,
  documentationIndex,
  currentRoadmap,
  currentManualQa,
  manualQa,
  ci,
  googleGuard,
  googleValidator,
  cleanScript,
  cleanCiScript,
  pathSafety,
] = await Promise.all([
  read("package.json"),
  read("package-lock.json"),
  read("src/manifest.json"),
  read("README.md"),
  read("docs/release.md"),
  read("docs/release-3.0.0.md"),
  read("docs/deployment-3.0.0.md"),
  read("docs/deployment.md"),
  read("docs/README.md"),
  read("docs/roadmap.md"),
  read("docs/manual-qa.md"),
  read("docs/manual-qa-3.0.0.md"),
  read(".github/workflows/ci.yml"),
  read("scripts/require-google-oauth.mjs"),
  read("scripts/google-oauth-client.mjs"),
  read("scripts/clean.mjs"),
  read("scripts/clean-ci.mjs"),
  read("scripts/path-safety.mjs"),
]);

const packageJson = JSON.parse(packageSource);

if (selected("build-cleanup")) {
  const googleBuild = packageJson.scripts?.["build:google"];
  assert.equal(typeof googleBuild, "string", "package.json must expose build:google");
  assert.match(googleBuild, /require-google-oauth\.mjs/, "build:google must reject missing OAuth configuration");
  assert.match(googleBuild, /node build\.mjs --google/, "build:google must select the explicit Google profile");
  assert.match(googleBuild, /--outdir=build-google\b/, "build:google must write build-google/");
  assert.match(googleBuild, /validate-build-output\.mjs build-google google/, "build:google must validate the generated Google profile");

  assert.equal(packageJson.scripts?.clean, "node scripts/clean.mjs", "clean must use the portable Node cleanup entrypoint");
  assert.match(cleanScript, /removePathWithinBoundary/,
    "Local cleanup must delegate to the shared bounded remover");
  assert.match(cleanCiScript, /removePathWithinBoundary/,
    "Self-hosted CI cleanup must delegate to the shared bounded remover");
  assert.match(pathSafety, /lstat/,
    "Shared cleanup safety must inspect links without following them");
  assert.match(pathSafety, /intermediate symbolic link or junction/,
    "Shared cleanup safety must reject intermediate links");
  for (const directory of ["build", "build-blocker-only", "build-google"]) {
    assert.ok(cleanScript.includes(`"${directory}"`), `clean.mjs must remove ${directory}/`);
    assert.ok(cleanCiScript.includes(`"${directory}"`), `clean-ci.mjs must remove ${directory}/`);
  }
}

if (selected("oauth")) {
  assert.match(googleGuard, /requireGoogleOAuthClientId\(\)/,
    "Google build guard must delegate to the shared strict OAuth validator");
  assert.match(googleValidator, /GOOGLE_OAUTH_CLIENT_ID is required/,
    "Shared Google validation must reject a missing client ID");
  assert.ok(googleValidator.includes("\\.apps\\.googleusercontent\\.com"),
    "Shared Google validation must enforce the Chrome OAuth client format");
  for (const placeholderToken of ["REPLACE", "TODO", "EXAMPLE", "YOUR", "CHANGEME", "PLACEHOLDER"]) {
    assert.ok(googleValidator.includes(placeholderToken),
      `Shared Google validation must reject placeholder token: ${placeholderToken}`);
  }
}

if (selected("documentation")) {
  for (const [name, source] of [
    ["README", readme],
    ["release notes", releaseNotes],
    ["legacy deployment guide", deployment],
    ["deployment guide", currentDeployment],
    ["manual QA", manualQa],
  ]) {
    assert.match(source, /build-google\//, `${name} must document build-google/`);
    assert.match(source, /GOOGLE_OAUTH_CLIENT_ID/, `${name} must document build-time Google OAuth configuration`);
    assert.doesNotMatch(source, /(?:^|\W)dist(?:-blocker-only)?\//m, `${name} must not reference obsolete dist output folders`);
  }
  for (const [name, source] of [["README", readme], ["release notes", releaseNotes], ["legacy deployment guide", deployment], ["deployment guide", currentDeployment]]) {
    assert.ok(source.includes("REPLACE_WITH_REAL_CLIENT_ID.apps.googleusercontent.com"),
      `${name} must show an explicitly rejected OAuth placeholder`);
    assert.doesNotMatch(source, /1234567890-example\.apps\.googleusercontent\.com/,
      `${name} must not publish a syntactically accepted fake OAuth ID`);
    assert.match(source, /intentionally rejected/,
      `${name} must explain that the shown OAuth placeholder cannot be used as-is`);
  }

  // The maintained guides must remain discoverable; dated audit files are historical.
  for (const name of ["deployment.md", "release.md", "roadmap.md", "manual-qa.md",
    "code-coverage.md", "settings-inventory.md", "watch-mode.md", "self-hosted-runner.md"]) {
    assert.ok(documentationIndex.includes(`](${name})`), `Documentation index must link to ${name}`);
    await read(`docs/${name}`);
  }
  assert.ok(readme.includes("](docs/README.md)"), "README must link to maintained documentation");
  assert.ok(currentRoadmap.includes("](manual-qa.md)"), "Roadmap must link to current manual QA");
  for (const name of ["manual-qa-3.0.0.md", ...Array.from({ length: 14 }, (_, i) => `manual-qa-round${i + 39}.md`),
    "audit-2026-11-29-integration-handoff.md"]) {
    assert.ok(currentManualQa.includes(`](${name})`), `Manual QA plan must include ${name}`);
    await read(`docs/${name}`);
  }
  const blockedPage = await read("src/blocked/blocked.ts");
  const countdown = blockedPage.match(/const WAIT_SECONDS = (\d+);/)?.[1];
  assert.ok(countdown, "Blocked-page wait duration must be discoverable");
  assert.ok(readme.includes(`fixed ${countdown}-second countdown`),
    "README must describe the implemented unblock delay");
  assert.ok(manualQa.includes(`fixed ${countdown}-second unblock countdown`),
    "Manual QA must test the implemented unblock delay");
  const lock = JSON.parse(lockSource);
  const manifest = JSON.parse(manifestSource);
  const version = packageJson.version;
  assert.match(version, /^\d+\.\d+\.\d+$/, "Package must have a three-part extension version");
  assert.equal(manifest.version, version, "Source manifest must match package version");
  assert.equal(lock.version, version, "Lockfile must match package version");
  assert.equal(lock.packages?.[""]?.version, version, "Lockfile root package must match package version");
  assert.ok(readme.includes(`![Current source version v${version}](https://img.shields.io/badge/version-v${version}-`),
    "README must identify the current source version");
  assert.equal(releaseNotes.split(/\r?\n/)[0], `# Release Notes — Start Tab ${version}`,
    "Current release notes must match package version");
  assert.doesNotMatch(readme, /real OAuth client ID in `src\/manifest\.json`/, "README must not instruct users to edit the source manifest");
  assert.match(releaseNotes, /Start Page settings schema: version 4|Start Page schema 4/, "Release notes must document the current settings schema");
  assert.match(releaseNotes, /explicit Google profile/, "Release notes must describe deterministic build-profile selection");
  assert.match(manualQa, /npm run build:google/, "Manual QA must include the Google-enabled profile");
  assert.match(legacyReleaseNotes, /npm run build:google/,
    "The 3.0.0 release guide must use the explicit Google build profile");
  assert.match(legacyReleaseNotes, /build-google\//,
    "The 3.0.0 release guide must name the Google-enabled output directory");
  assert.doesNotMatch(legacyReleaseNotes, /GOOGLE_OAUTH_CLIENT_ID=[^\n]+ npm run build\s*$/m,
    "The 3.0.0 release guide must not claim the ordinary build consumes OAuth configuration");
}

if (selected("ci")) {
  assert.match(
    ci,
    /GOOGLE_OAUTH_CLIENT_ID:\s*ci-validation\.apps\.googleusercontent\.com[\s\S]*run: npm run build:google/,
    "CI must execute the Google-enabled build with a non-production validation ID",
  );
  assert.match(ci, /uses: actions\/checkout@v6[\s\S]*clean: false/,
    "Checkout must delegate deletion to the repository's bounded cleanup");
  assert.doesNotMatch(ci, /clean: true/,
    "Checkout must not run broad recursive git clean before bounded cleanup");
  assert.equal((ci.match(/run: node scripts\/clean-ci\.mjs/g) ?? []).length, 2,
    "CI must invoke the shared cleanup before validation and in the final always() step");
  assert.ok(cleanCiScript.includes('"build-google"'),
    "The delegated CI cleanup must remove the Google build output");
  assert.doesNotMatch(ci, /actions\/upload-artifact|Compress-Archive|retention-days:/, "CI must not upload build artifacts");
}

console.log(`Release validation passed: ${scope}`);
