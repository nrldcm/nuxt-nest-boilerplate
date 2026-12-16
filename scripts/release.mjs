import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const USAGE = 'Usage: node scripts/release.mjs <major|minor|patch|x.y.z> [--dry-run]';
const PROJECTS = ['api-boilerplate', 'web-boilerplate'];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const root = resolve(process.env.RELEASE_ROOT ?? join(import.meta.dirname, '..'));

function fail(message) {
  console.error(message);
  process.exit(1);
}

function compare(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function nextVersion(current, bump) {
  if (SEMVER.test(bump)) return bump;
  const [major, minor, patch] = current.split('.').map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  return fail(USAGE);
}

function releaseChangelog(text, version, date) {
  const heading = '## [Unreleased]';
  const start = text.indexOf(heading);
  if (start === -1) fail(`CHANGELOG.md has no "${heading}" section.`);

  const bodyStart = start + heading.length;
  const next = text.indexOf('\n## [', bodyStart);
  const bodyEnd = next === -1 ? text.length : next;
  const body = text.slice(bodyStart, bodyEnd).trim();
  if (!/^- /m.test(body)) fail('Nothing to release: the Unreleased section is empty.');

  return `${text.slice(0, bodyStart)}\n\n## [${version}] - ${date}\n\n${body}\n${text.slice(bodyEnd)}`;
}

function withVersion(file, version) {
  const text = readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  json.version = version;
  if (json.packages?.['']) json.packages[''].version = version;
  const output = `${JSON.stringify(json, null, 2)}\n`;
  return text.includes('\r\n') ? output.replaceAll('\n', '\r\n') : output;
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [bump, ...extra] = args.filter((arg) => arg !== '--dry-run');
if (!bump || extra.length) fail(USAGE);

const versions = PROJECTS.map((project) => JSON.parse(readFileSync(join(root, project, 'package.json'), 'utf8')).version);
if (new Set(versions).size !== 1) fail(`The projects have different versions: ${versions.join(', ')}.`);

const changelogPath = join(root, 'CHANGELOG.md');
const changelog = readFileSync(changelogPath, 'utf8').replaceAll('\r\n', '\n');
const released = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((match) => match[1]);
const version = nextVersion(versions[0], bump);
const newest = released.sort(compare).at(-1);
if (newest && compare(version, newest) <= 0) fail(`${version} must be higher than the last release, ${newest}.`);

const now = new Date();
const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');

const writes = new Map([[changelogPath, releaseChangelog(changelog, version, date)]]);
for (const project of PROJECTS) {
  for (const name of ['package.json', 'package-lock.json']) {
    const file = join(root, project, name);
    if (existsSync(file)) writes.set(file, withVersion(file, version));
  }
}

if (!dryRun) for (const [file, content] of writes) writeFileSync(file, content);

console.log(`${dryRun ? 'Would release' : 'Prepared'} v${version} (${date}).`);
if (!dryRun) {
  console.log(`Review the changes, then:\n  git commit -am "Release v${version}"\n  git tag -a v${version} -m "v${version}"\n  git push --follow-tags`);
}
