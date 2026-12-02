import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VERSION } from "../dist/version.js";
import { main } from "../dist/cli.js";
import { PoeNinja } from "../dist/market-data/provider.js";
import { extractReleaseNotes, releasePlan } from "../scripts/release-policy.mjs";
import YAML from "yaml";

test("release guard accepts the coordinated release version", () => {
  const prerelease = VERSION.includes("-rc.");
  const result = spawnSync(
    process.execPath,
    ["scripts/release-check.mjs", `v${VERSION}`],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `version=${VERSION}\nimage_tag=${VERSION}\nlatest_tag=${prerelease ? "" : "latest"}\nprerelease=${prerelease}\nmake_latest=${!prerelease}\n`,
  );
});

const [major, minor, patch] = VERSION.split(/[.-]/);
const rc = VERSION.match(/^(.*)-rc\.(\d+)$/);
for (const tag of [
  "v0.0.0",
  `v${major}.${minor}.${Number(patch) + 1}`,
  `v${VERSION}-rc.1`,
  VERSION,
  `v${VERSION}-invalid`,
  `v0${VERSION}`,
  `v${rc ? `${rc[1]}-rc.${Number(rc[2]) + 1}` : `${VERSION}-rc.1`}`,
  "v0.4.0-rc.0",
  "v0.4.0-rc.01",
  "v0.4.0-beta.1",
])
  test(`release guard rejects ${tag} before publishing`, () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/release-check.mjs", tag],
      { encoding: "utf8" },
    );
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Release tag must/);
  });

test("checked-in release version has matching package version and changelog notes", async () => {
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const changelog = await readFile("CHANGELOG.md", "utf8");
  const prerelease = VERSION.includes("-rc.");
  assert.equal(packageJson.version, VERSION);
  assert.ok(extractReleaseNotes(VERSION, changelog));
  assert.deepEqual(releasePlan(`v${VERSION}`, VERSION), {
    version: VERSION,
    image_tag: VERSION,
    latest_tag: prerelease ? "" : "latest",
    prerelease: String(prerelease),
    make_latest: String(!prerelease),
  });
});

test("release policy publishes only the exact RC image tag and excludes it from latest", () => {
  assert.deepEqual(
    releasePlan("v0.4.0-rc.1", "0.4.0-rc.1"),
    {
      version: "0.4.0-rc.1",
      image_tag: "0.4.0-rc.1",
      latest_tag: "",
      prerelease: "true",
      make_latest: "false",
    },
  );
});

test("release policy keeps stable exact and latest image tags and a full release", () => {
  assert.deepEqual(
    releasePlan("v0.4.0", "0.4.0"),
    {
      version: "0.4.0",
      image_tag: "0.4.0",
      latest_tag: "latest",
      prerelease: "false",
      make_latest: "true",
    },
  );
});

test("release preflight requires notes for the exact release heading", () => {
  assert.throws(
    () => extractReleaseNotes("0.4.0-rc.1", "## Unreleased\n\n- Pending\n"),
    /CHANGELOG.md must contain non-empty release notes under ## 0.4.0-rc.1/,
  );
  assert.throws(
    () => releasePlan("v0.4.0-beta.1", "0.4.0-beta.1"),
    /Release tag must exactly match/,
  );
});

test("release notes passed to GitHub use the same section parser as preflight", () => {
  assert.equal(
    extractReleaseNotes("0.4.0-rc.1", "## 0.4.0-rc.1\n\n- Candidate\n\n## Unreleased\n- Pending"),
    "- Candidate\n",
  );
  assert.equal(
    extractReleaseNotes("0.3.0", "## 0.3.0 — 2026-01-02\n\n- Dated notes\n"),
    "- Dated notes\n",
  );
});

test("release workflow lowercases the repository path for GHCR", async () => {
  const workflow = await readFile(".github/workflows/release.yaml", "utf8");
  assert.match(workflow, /image="ghcr\.io\/\$\{GITHUB_REPOSITORY,,\}"/);
  assert.match(workflow, /if \[ -n "\$LATEST_TAG" \]; then[\s\S]*docker push "\$image:\$LATEST_TAG"/);
  assert.match(workflow, /gh release edit[^\n]*--draft=false --prerelease="\$PRERELEASE" --latest="\$MAKE_LATEST"/);
  assert.match(workflow, /gh release create[^\n]*--prerelease="\$PRERELEASE" --latest="\$MAKE_LATEST"/);
  assert.ok(
    workflow.indexOf("node scripts/release-check.mjs") <
      workflow.indexOf("docker push \"$image:$IMAGE_TAG\""),
    "release validation must happen before the image is pushed",
  );
});

test("published Compose files use the exact release image and build overlays retain source tags", async () => {
  for (const [file, service] of [
    ["compose.yaml", "reporter"],
    ["compose.market.yaml", "market"],
  ]) {
    const compose = YAML.parse(await readFile(file, "utf8"));
    assert.equal(
      compose.services[service].image,
      `ghcr.io/inferlopec/poe2-economy-reporter:${VERSION}`,
    );
  }
  for (const [file, service] of [
    ["compose.build.yaml", "reporter"],
    ["compose.market.build.yaml", "market"],
  ]) {
    const compose = YAML.parse(await readFile(file, "utf8"));
    assert.equal(compose.services[service].image, "poe2-economy-reporter:source");
  }
});

test("version output needs no configuration, bot token, network or production writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poe-version-"));
  const original = globalThis.fetch;
  const env = { ...process.env };
  try {
    process.env.MARKET_CONFIG_PATH = join(dir, "invalid-or-missing-config.yaml");
    process.env.DATA_DIR = dir;
    delete process.env.FLUXER_BOT_TOKEN;
    globalThis.fetch = async () => {
      throw Error("Network forbidden");
    };
    const lines = [];
    await main(["--version"], (line) => lines.push(line));
    assert.deepEqual(lines, [`poe2-economy-reporter ${VERSION}`]);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    globalThis.fetch = original;
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  }
});

test("public API User-Agent identifies the installed release", async () => {
  const provider = new PoeNinja(async (_url, options) => {
    const userAgent = new Headers(options?.headers).get("User-Agent") ?? "";
    assert.match(
      userAgent,
      new RegExp(`^PoE2EconomyReporter/${VERSION.replaceAll(".", "\\.")} `),
    );
    return Response.json([{ id: "Example League", name: "Example League" }]);
  });
  await provider.discover(null, new AbortController().signal, Date.now() + 60_000);
});

test("unknown CLI commands including removed preview reject with usage", async () => {
  await assert.rejects(() => main(["preview", "--demo"]), /Usage:/);
});
