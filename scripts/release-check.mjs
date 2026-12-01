import { readFileSync, writeFileSync } from "node:fs";
import { VERSION } from "../src/version.ts";
import { extractReleaseNotes, releasePlan } from "./release-policy.mjs";

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const lock = JSON.parse(
  readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
);
if (
  lock.version !== packageJson.version ||
  lock.packages[""].version !== packageJson.version ||
  VERSION !== packageJson.version
)
  throw Error("Package, lockfile and runtime release versions must match");
const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
if (!dockerfile.includes(`ARG VERSION=${VERSION}\n`))
  throw Error("Docker default version must match the release");
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const plan = releasePlan(process.argv[2], packageJson.version);
const releaseNotes = extractReleaseNotes(packageJson.version, changelog);
if (process.env.RELEASE_NOTES_PATH)
  writeFileSync(process.env.RELEASE_NOTES_PATH, releaseNotes);
for (const [key, value] of Object.entries(plan)) console.log(`${key}=${value}`);
