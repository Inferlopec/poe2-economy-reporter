import assert from "node:assert/strict";
import test from "node:test";
import {extractMarkdownLinks, githubHeadingAnchors, validateDocumentLinks} from "../scripts/check-doc-links.mjs";

test("GitHub heading anchors handle punctuation and duplicate headings", () => {
  const anchors = githubHeadingAnchors("# M7 — Market Alerts\n## Item's Price & Cache\n## Item's Price & Cache\n# Foo\n# Foo-1\n# Foo");
  assert.deepEqual([...anchors], ["m7--market-alerts", "items-price--cache", "items-price--cache-1", "foo", "foo-1", "foo-2"]);
});

test("headings inside fenced examples do not create anchors", () => {
  assert.deepEqual([...githubHeadingAnchors("# Visible\n```md\n# Hidden\n```")], ["visible"]);
});

test("link extraction ignores fenced and inline code", () => {
  const links = extractMarkdownLinks("[valid](guide.md)\n`[code](missing.md)`\n```md\n[x](also-missing.md)\n```");
  assert.deepEqual(links.map(({target}) => target), ["guide.md"]);
});

test("relative files, reference links and GitHub heading anchors are checked offline", () => {
  const docs = new Map([
    ["README.md", "[guide](docs/guide.md#quick-start)\n[reference][spec]\n\n[spec]: docs/spec.md#daily"],
    ["docs/guide.md", "# Quick Start"],
    ["docs/spec.md", "# Daily"],
  ]);
  assert.deepEqual(validateDocumentLinks(docs, "/virtual/repo"), []);
});

test("missing files and anchors fail with source locations", () => {
  const docs = new Map([
    ["README.md", "[missing](docs/nope.md)\n[heading](docs/guide.md#wrong)"],
    ["docs/guide.md", "# Right"],
  ]);
  assert.deepEqual(validateDocumentLinks(docs, "/virtual/repo"), [
    "README.md:1: missing file: docs/nope.md",
    "README.md:2: missing heading #wrong in docs/guide.md",
  ]);
});

test("heading fragments are case-sensitive and malformed escapes are reported", () => {
  const docs = new Map([
    ["README.md", "[case](docs/guide.md#Right)\n[encoding](docs/%ZZ.md)"],
    ["docs/guide.md", "# right"],
  ]);
  assert.deepEqual(validateDocumentLinks(docs, "/virtual/repo"), [
    "README.md:1: missing heading #Right in docs/guide.md",
    "README.md:2: malformed URL encoding: docs/%ZZ.md",
  ]);
});
