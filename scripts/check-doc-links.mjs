#!/usr/bin/env node
import {readdirSync, readFileSync, statSync} from "node:fs";
import {dirname, join, normalize, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const markdown = /\.(?:md|markdown|mdx)$/i;

function decodeHeading(value) {
  return value
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
}

export function githubHeadingAnchors(content) {
  const used = new Set();
  const anchors = new Set();
  for (const line of maskFencedCode(content).split(/\r?\n/)) {
    const heading = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/)?.[1];
    if (!heading) continue;
    const text = decodeHeading(heading)
      .replace(/!?(\[([^\]]*)\])\([^)]*\)/g, "$2")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/<[^>]*>/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    let slug = text;
    let suffix = 1;
    while (used.has(slug)) slug = `${text}-${suffix++}`;
    used.add(slug);
    anchors.add(slug);
  }
  return anchors;
}

function maskFencedCode(content) {
  return content.replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1\s*$/gm,
    (block) => block.replace(/[^\n]/g, " "));
}

function maskCode(content) {
  return maskFencedCode(content)
    .replace(/`[^`\n]*`/g, (code) => code.replace(/[^\n]/g, " "));
}

export function extractMarkdownLinks(content) {
  const source = maskCode(content);
  const links = [];
  const pattern = /!?(?:\[[^\]]*\])\(\s*(<[^>]+>|(?:\\.|[^\\\s()]+|\([^)]*\))+)\s*(?:[^)]*)\)/g;
  for (const match of source.matchAll(pattern)) {
    const target = match[1].replace(/^<|>$/g, "").replace(/\\([\\()])/g, "$1");
    const prefix = source.slice(0, match.index);
    links.push({target, line: prefix.split("\n").length});
  }
  const references = /^\s*\[[^\]]+\]:\s*(<[^>]+>|\S+)/gm;
  for (const match of source.matchAll(references)) {
    const target = match[1].replace(/^<|>$/g, "");
    links.push({target, line: source.slice(0, match.index).split("\n").length});
  }
  return links;
}

function insideRoot(path, rootPath) {
  return path === rootPath || path.startsWith(`${rootPath}${sep}`);
}

export function validateDocumentLinks(documents, repoRoot = root) {
  const rootPath = resolve(repoRoot);
  const errors = [];
  const anchorsByPath = new Map();
  for (const [file, content] of documents) {
    if (markdown.test(file)) anchorsByPath.set(normalize(file), githubHeadingAnchors(content));
  }
  for (const [source, content] of documents) {
    if (!markdown.test(source)) continue;
    for (const {target, line} of extractMarkdownLinks(content)) {
      if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
      const hash = target.indexOf("#");
      const pathname = (hash < 0 ? target : target.slice(0, hash)).split("?")[0];
      let fragment = "";
      let decodedPath;
      try {
        fragment = hash < 0 ? "" : decodeURIComponent(target.slice(hash + 1));
        decodedPath = decodeURIComponent(pathname || source);
      } catch {
        errors.push(`${source}:${line}: malformed URL encoding: ${target}`);
        continue;
      }
      let destination = resolve(rootPath, dirname(source), decodedPath);
      if (!pathname) destination = resolve(rootPath, source);
      if (!insideRoot(destination, rootPath)) {
        errors.push(`${source}:${line}: path escapes repository: ${target}`);
        continue;
      }
      try {
        const info = statSync(destination);
        if (info.isDirectory()) {
          if (!fragment) continue;
          destination = join(destination, "README.md");
        }
      } catch {
        // The following branch reports the missing target with the source link.
      }
      let relativeDestination = normalize(destination.slice(rootPath.length + 1));
      if (!relativeDestination) relativeDestination = "README.md";
      let destinationContent = documents.get(relativeDestination);
      if (destinationContent === undefined) {
        try { destinationContent = readFileSync(destination, "utf8"); }
        catch {
          errors.push(`${source}:${line}: missing file: ${target}`);
          continue;
        }
      }
      if (fragment && markdown.test(relativeDestination)) {
        let anchors = anchorsByPath.get(relativeDestination);
        if (!anchors) anchors = githubHeadingAnchors(destinationContent);
        if (!anchors.has(fragment)) errors.push(`${source}:${line}: missing heading #${fragment} in ${relativeDestination}`);
      }
    }
  }
  return errors;
}

function main() {
  const files = [];
  const visit = (directory, relative = "") => {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
      const childPath = join(directory, entry.name);
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(childPath, childRelative);
      else if (markdown.test(entry.name)) files.push(childRelative);
    }
  };
  visit(root);
  files.sort();
  const documents = new Map();
  for (const file of files) documents.set(file, readFileSync(join(root, file), "utf8"));
  const errors = validateDocumentLinks(documents, root);
  if (errors.length) {
    process.stderr.write(`${errors.join("\n")}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`Checked ${documents.size} Markdown files; internal links are valid.\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
