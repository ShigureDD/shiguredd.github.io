// Site checks run by `yarn test` locally and in CI (.github/workflows/deploy-docusaurus.yml).
// Uses only Node's built-in test runner, so there are no extra dependencies.
//
// Run after `yarn build` to include the built pages in the checks.
// Set SITE_ROOT to run the checks against another checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.env.SITE_ROOT ?? process.cwd());
const BUILD = path.join(ROOT, 'build');

// Directories that are never part of the published site or the repo content.
const SKIP_DIRS = new Set(['node_modules', '.git', '.docusaurus', '.yarn', '.cache', '.temp']);
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.avif', '.bmp', '.svgz',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.wav', '.webm', '.mov',
  '.zip', '.gz', '.tgz', '.7z', '.pdf', '.docx', '.xlsx', '.pptx',
  '.wasm', '.exe', '.dll', '.so', '.dylib', '.pyc', '.jar',
]);

/** Recursively list files under dir, skipping SKIP_DIRS. */
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function readText(file) {
  if (BINARY_EXT.has(path.extname(file).toLowerCase())) return null;
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8000).includes(0)) return null; // binary file
  return buf.toString('utf8');
}

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

// ---------------------------------------------------------------------------
// Privacy: the owner's full legal name must not appear anywhere in the repo or
// on any built page. The site uses "Tom Lam", "Tom" or "ShigureDD" instead.
// The terms are base64-encoded so this file does not publish the name itself.
// ---------------------------------------------------------------------------
const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');
const latinName = decode('Y2h1biB5aXU='); // given name, romanised
const chineseName = decode('5p6X5L+K5aCv'); // full name, Chinese
const FORBIDDEN = [
  // Matches with any spacing or separator between the two words (space, none, ".", "_", "-").
  new RegExp(latinName.split(' ').join('[\\s._-]*'), 'i'),
  new RegExp(chineseName),
  new RegExp(chineseName.slice(1)), // given name in Chinese
];

test('full name does not appear in the repo or on any built page', () => {
  const hits = [];
  for (const file of walk(ROOT)) {
    const text = readText(file);
    if (text === null) continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (FORBIDDEN.some((re) => re.test(line))) hits.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(
    hits,
    [],
    `Full name found. Use "Tom Lam", "Tom" or "ShigureDD" instead:\n  ${hits.join('\n  ')}`,
  );
});

// ---------------------------------------------------------------------------
// Docs sidebar metadata
// ---------------------------------------------------------------------------
test('every _category_.json is valid JSON without a BOM and has a label', () => {
  const files = walk(path.join(ROOT, 'docs')).filter((f) => path.basename(f) === '_category_.json');
  assert.ok(files.length > 0, 'expected at least one _category_.json under docs/');
  for (const file of files) {
    const buf = fs.readFileSync(file);
    assert.ok(
      !(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf),
      `${rel(file)} starts with a UTF-8 BOM; save it as UTF-8 without BOM`,
    );
    let json;
    assert.doesNotThrow(() => {
      json = JSON.parse(buf.toString('utf8'));
    }, `${rel(file)} is not valid JSON`);
    assert.equal(typeof json.label, 'string', `${rel(file)} needs a "label"`);
  }
});

test('docs front matter blocks are closed', () => {
  const docs = walk(path.join(ROOT, 'docs')).filter((f) => /\.mdx?$/.test(f));
  for (const file of docs) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (!text.startsWith('---')) continue;
    const closed = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.test(text);
    assert.ok(closed, `${rel(file)} opens front matter with --- but never closes it`);
  }
});

// ---------------------------------------------------------------------------
// Content invariants (see "Content invariants" in AGENTS.md):
// every doc and blog post cites its sources and has a zh-Hant mirror.
// Empty placeholder files are skipped; fill them in or delete them.
// ---------------------------------------------------------------------------
const ZH_DOCS = path.join(ROOT, 'i18n', 'zh-Hant', 'docusaurus-plugin-content-docs', 'current');
const ZH_BLOG = path.join(ROOT, 'i18n', 'zh-Hant', 'docusaurus-plugin-content-blog');
const isEmpty = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim() === '';
const contentDocs = () =>
  walk(path.join(ROOT, 'docs')).filter((f) => /\.mdx?$/.test(f) && !isEmpty(f));
const blogPosts = () =>
  walk(path.join(ROOT, 'blog')).filter(
    (f) => /\.mdx?$/.test(f) && !path.basename(f).startsWith('_') && !isEmpty(f),
  );

test('every doc has a References section', () => {
  const missing = contentDocs()
    .filter((f) => !/^## References\s*$/m.test(fs.readFileSync(f, 'utf8')))
    .map(rel);
  assert.deepEqual(missing, [], `Add a "## References" section to:\n  ${missing.join('\n  ')}`);
});

test('every doc has a zh-Hant mirror with a 參考資料 section', () => {
  const problems = [];
  for (const file of contentDocs()) {
    const mirror = path.join(ZH_DOCS, path.relative(path.join(ROOT, 'docs'), file));
    if (!fs.existsSync(mirror)) problems.push(`${rel(file)}: no mirror at ${rel(mirror)}`);
    else if (!/^## 參考資料\s*$/m.test(fs.readFileSync(mirror, 'utf8')))
      problems.push(`${rel(mirror)}: no "## 參考資料" section`);
  }
  assert.deepEqual(problems, [], `zh-Hant mirror problems:\n  ${problems.join('\n  ')}`);
});

test('every blog post has a zh-Hant mirror', () => {
  const missing = blogPosts()
    .filter((f) => !fs.existsSync(path.join(ZH_BLOG, path.relative(path.join(ROOT, 'blog'), f))))
    .map(rel);
  assert.deepEqual(missing, [], `Add zh-Hant mirrors under ${rel(ZH_BLOG)} for:\n  ${missing.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// Skills backup: dependency manifests must keep their ".backup" suffix so GitHub's
// dependency graph and Dependabot ignore the backup. Keep in sync with
// $Manifest in .agent/skills-sync.ps1.
// ---------------------------------------------------------------------------
const MANIFEST =
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|.*requirements.*\.(txt|in)|pyproject\.toml|setup\.py|setup\.cfg|Pipfile|Pipfile\.lock|poetry\.lock|uv\.lock|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|Gemfile|Gemfile\.lock|.*\.gemspec|composer\.json|composer\.lock|pom\.xml|build\.gradle|build\.gradle\.kts|gradle\.lockfile|.*\.csproj|.*\.vbproj|.*\.fsproj|packages\.config|packages\.lock\.json|Directory\.Packages\.props|pubspec\.yaml|pubspec\.lock|mix\.exs|mix\.lock|Package\.swift|Package\.resolved|action\.ya?ml)$/i;
const SKILLS_BACKUP = path.join(ROOT, '.agent', 'skills-backup');

test('skills backup has no raw dependency manifests', { skip: !fs.existsSync(SKILLS_BACKUP) && 'no skills backup' }, () => {
  const raw = walk(SKILLS_BACKUP).filter((f) => MANIFEST.test(path.basename(f))).map(rel);
  assert.deepEqual(raw, [], `Run ./.agent/skills-sync.ps1 -Neutralize to rename:\n  ${raw.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// Built site smoke test (runs only after `yarn build`)
// ---------------------------------------------------------------------------
const KEY_PAGES = [
  'index.html',
  '404.html',
  'about/index.html',
  'docs/intro/index.html',
  'blog/index.html',
  'zh-Hant/index.html',
  'zh-Hant/docs/intro/index.html',
];

test('key pages exist in the build output', { skip: !fs.existsSync(BUILD) && 'run `yarn build` first' }, () => {
  for (const page of KEY_PAGES) {
    const file = path.join(BUILD, page);
    assert.ok(fs.existsSync(file), `missing build/${page}`);
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, /<title>[^<]+<\/title>/, `build/${page} has no <title>`);
  }
});
