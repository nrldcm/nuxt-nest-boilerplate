// Checks the documentation against the code, so it never points to something that is not there.
//   node scripts/check-docs.mjs
// 1. Every relative link and image in the markdown files leads to a file, and every #heading exists.
// 2. In the AGENTS.md files, every path, `npm run` command and code name in backticks exists.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const SKIP = new Set(['node_modules', '.git', '.nuxt', '.output', 'dist', 'coverage', 'test-results', 'playwright-report', 'data', '.agents', '.claude']);
const APPS = ['api-boilerplate', 'web-boilerplate'];
/** Names in the examples, which are meant not to exist. */
const EXAMPLES = /things|AddThings/i;
const problems = [];

function walk(dir, wanted, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith('dist-')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, wanted, found);
    else if (wanted.test(entry.name)) found.push(path);
  }
  return found;
}

const withoutCode = (text) => text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').replace(/`[^`\n]*`/g, '');
const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[`*]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
const headings = (file) => new Set([...readFileSync(file, 'utf8').replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => slug(m[1])));

const markdown = walk(root, /\.md$/);
let links = 0;
for (const file of markdown) {
  for (const [, target] of withoutCode(readFileSync(file, 'utf8')).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    links += 1;
    const [path, anchor] = decodeURIComponent(target).split('#');
    const to = path ? resolve(dirname(file), path) : file;
    const from = relative(root, file);
    if (!existsSync(to)) problems.push(`${from}: link to ${target}, which does not exist`);
    else if (anchor && to.endsWith('.md') && !headings(to).has(anchor)) problems.push(`${from}: ${target} has no such heading`);
  }
}

const scripts = new Set(APPS.flatMap((app) => Object.keys(JSON.parse(readFileSync(join(root, app, 'package.json'), 'utf8')).scripts)));
let source;
const inSource = (name) => {
  source ??= [...APPS.map((app) => join(root, app)), join(root, 'scripts')].flatMap((dir) => walk(dir, /\.(ts|mjs|vue)$/)).map((file) => readFileSync(file, 'utf8')).join('\n');
  return source.includes(name);
};
let names = 0;
for (const file of markdown.filter((path) => path.endsWith('AGENTS.md') && path !== join(root, 'api-boilerplate', 'AGENTS.md'))) {
  for (const [, code] of readFileSync(file, 'utf8').replace(/^```[\s\S]*?^```.*$/gm, '').matchAll(/`([^`\n]+)`/g)) {
    if (EXAMPLES.test(code) || code.includes('...') || /^\.\w+$/.test(code)) continue;
    const command = /^npm (?:run )?([\w:]+)/.exec(code);
    const script = /^node (\S+\.mjs)/.exec(code);
    const known = command
      ? scripts.has(command[1])
      : script
        ? existsSync(join(root, script[1]))
        : /^[\w.@-]+(\/[\w.@[\]-]+)*\/?$/.test(code) && /[/.]/.test(code) && !code.startsWith('.env') && code !== 'dist/'
          ? [root, dirname(file), ...APPS.map((app) => join(root, app))].some((base) => existsSync(join(base, code))) && (!code.endsWith('/') || statSync(join(root, code), { throwIfNoEntry: false })?.isDirectory() !== false)
          : /^[@A-Za-z_]\w*(\(.*\))?$/.test(code)
            ? inSource(code.replace(/\(.*$/, ''))
            : true;
    names += 1;
    if (!known) problems.push(`${relative(root, file)}: \`${code}\` is not in the project`);
  }
}

for (const problem of problems) console.error(problem);
console.log(`${markdown.length} pages, ${links} links, ${names} names checked, ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
process.exit(problems.length ? 1 : 0);
