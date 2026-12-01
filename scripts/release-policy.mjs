const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/;

export function releasePlan(tag, version) {
  if (!VERSION_PATTERN.test(version) || tag !== `v${version}`)
    throw Error(
      "Release tag must exactly match a stable MAJOR.MINOR.PATCH or numbered -rc.N package version",
    );

  const prerelease = version.includes("-rc.");
  return {
    version,
    image_tag: version,
    latest_tag: prerelease ? "" : "latest",
    prerelease: String(prerelease),
    make_latest: String(!prerelease),
  };
}

export function extractReleaseNotes(version, changelog) {
  const lines = changelog.split(/\r?\n/);
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sectionHeading = new RegExp(
    `^##\\s+${escapedVersion}(?:\\s+—\\s+\\d{4}-\\d{2}-\\d{2})?\\s*$`,
  );
  const heading = lines.findIndex((line) => sectionHeading.test(line));
  const nextHeading = lines.findIndex(
    (line, index) => index > heading && /^##\s/.test(line),
  );
  const notes =
    heading < 0
      ? ""
      : lines
          .slice(heading + 1, nextHeading < 0 ? undefined : nextHeading)
          .join("\n")
          .trim();
  if (!notes)
    throw Error(`CHANGELOG.md must contain non-empty release notes under ## ${version}`);
  return `${notes}\n`;
}
