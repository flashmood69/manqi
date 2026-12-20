// License compliance (DECISIONS B-17, B-111): checks the license of every third-party package
// that a ManQI release ships, and writes THIRD_PARTY_NOTICES with their license texts.
//
//   npm run licenses              check, then write THIRD_PARTY_NOTICES
//   npm run licenses -- --check   check, and fail if THIRD_PARTY_NOTICES is not up to date (CI)
//
// What ships:
// - the server (the Docker image and the native installs): every package `npm ci --omit=dev`
//   installs, i.e. the package-lock entries that are not dev-only;
// - the web app (the SPA and service worker in dist/web): the packages Vite actually bundles,
//   found by building both without writing anything.
// Components embedded inside a package without their own license file are listed in EMBEDDED.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { build, type Plugin } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const OUT = path.join(root, 'THIRD_PARTY_NOTICES');
const { values: opts } = parseArgs({ options: { check: { type: 'boolean', default: false } } });

/** B-17 point 5 (and A-21): licenses a shipped package may have. MPL-2.0 only unmodified. */
const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'MPL-2.0',
]);

/**
 * Packages whose package.json names no license, with the license their LICENSE file states
 * (checked by hand; the check fails for any other package without one).
 */
const DECLARED_BY_FILE: Record<string, string> = { 'png-js': 'MIT' };

/** Third-party components inside a shipped package that has no license file of theirs. */
const EMBEDDED = [
  {
    name: 'Roboto fonts (in pdfmake/fonts, used for PDF reports)',
    license: 'Apache-2.0',
    source: 'https://github.com/googlefonts/roboto',
    in: 'server',
  },
  {
    name: 'ZXing-C++ (compiled into zxing-wasm, the QR decoder)',
    license: 'Apache-2.0',
    source: 'https://github.com/zxing-cpp/zxing-cpp',
    in: 'web',
  },
] as const;

type Pkg = { name: string; version: string; license: string; dir: string; in: Set<string> };

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Whether an SPDX expression (`A OR B`, `A AND B`, parentheses) is allowed. */
export function allowed(expression: string): boolean {
  const ors = expression.replace(/[()]/g, '').split(/\s+OR\s+/);
  return ors.some((alt) => alt.split(/\s+AND\s+/).every((id) => ALLOWED.has(id.trim())));
}

function packageName(dir: string): string {
  const parts = dir.split('node_modules/').pop()?.split('/') ?? [];
  return parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : (parts[0] ?? dir);
}

const packages = new Map<string, Pkg>();
function add(dir: string, where: 'server' | 'web') {
  const manifest = readJson<{ name?: string; version: string; license?: unknown }>(
    path.join(root, dir, 'package.json'),
  );
  const name = manifest.name ?? packageName(dir);
  const key = `${name}@${manifest.version}`;
  const known = packages.get(key);
  if (known) {
    known.in.add(where);
    return;
  }
  const license =
    typeof manifest.license === 'string' ? manifest.license : (DECLARED_BY_FILE[name] ?? '');
  packages.set(key, { name, version: manifest.version, license, dir, in: new Set([where]) });
}

// The server: what `npm ci --omit=dev` installs.
type Lock = { packages: Record<string, { dev?: boolean; devOptional?: boolean }> };
const lock = readJson<Lock>(path.join(root, 'package-lock.json'));
for (const [dir, entry] of Object.entries(lock.packages)) {
  if (dir === '' || entry.dev || entry.devOptional) continue;
  if (!existsSync(path.join(root, dir, 'package.json'))) continue; // an optional package not installed here
  add(dir, 'server');
}

// The web app: the packages Vite bundles into the SPA and the service worker.
function collect(found: Set<string>): Plugin {
  return {
    name: 'manqi-collect-packages',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        const ids = output.type === 'chunk' ? Object.keys(output.modules) : [];
        if (output.type === 'asset') ids.push(...(output.originalFileNames ?? []));
        for (const id of ids) {
          const normalized = id.replaceAll('\\', '/').replace(/^\0/, '');
          const at = normalized.lastIndexOf('node_modules/');
          if (at === -1) continue;
          const rest = normalized.slice(at + 'node_modules/'.length).split('/');
          const name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
          if (name) found.add(`node_modules/${name}`);
        }
      }
    },
  };
}
const bundled = new Set<string>();
await build({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  logLevel: 'silent',
  build: { write: false },
  plugins: [collect(bundled)],
});
await build({
  root,
  configFile: false,
  logLevel: 'silent',
  build: {
    write: false,
    lib: { entry: path.join(root, 'src/web/sw.ts'), formats: ['iife'], name: 'sw' },
  },
  plugins: [collect(bundled)],
});
for (const dir of bundled) add(dir, 'web');

// The check.
const problems = [...packages.values()]
  .filter((p) => !p.license || !allowed(p.license))
  .map((p) => `${p.name}@${p.version}: ${p.license || 'no license declared'}`);

// The notices.
const LICENSE_FILE = /^(licen[cs]e|copying)([.-].*)?$/i;
const NOTICE_FILE = /^notice(\..*)?$/i;
function texts(dir: string, pattern: RegExp): string[] {
  return readdirSync(path.join(root, dir))
    .filter((f) => pattern.test(f))
    .sort()
    .map((f) =>
      readFileSync(path.join(root, dir, f), 'utf8')
        .replace(/\r\n/g, '\n')
        .trim(),
    );
}
/** The MIT License text, for MIT packages that ship only the word "MIT". */
const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/**
 * A package without a license file: the License section of its README when it has one, then
 * the license and author from its package.json.
 */
function withoutLicenseFile(p: Pkg): string {
  const readme = readdirSync(path.join(root, p.dir)).find((f) => /^readme(\..*)?$/i.test(f));
  const text = readme
    ? readFileSync(path.join(root, p.dir, readme), 'utf8').replace(/\r\n/g, '\n')
    : '';
  const section = /^#+\s*licen[cs]e\b.*\n([\s\S]*?)(?=^#+\s|(?![\s\S]))/im.exec(text)?.[1]?.trim();
  const manifest = readJson<{ author?: string | { name?: string } }>(
    path.join(root, p.dir, 'package.json'),
  );
  const author = typeof manifest.author === 'string' ? manifest.author : manifest.author?.name;
  return [
    `The package has no license file. Its package.json declares ${p.license}${author ? `; author: ${author}` : ''}.`,
    ...(section ? ['', 'From its README:', '', section] : []),
    // The MIT License asks for its text to go with the software; add it when nothing did.
    ...(p.license === 'MIT' && !section?.includes('Permission is hereby granted')
      ? ['', `The MIT License${author ? `, copyright the author (${author})` : ''}:`, '', MIT_TEXT]
      : []),
  ].join('\n');
}

const apache = [...packages.values()].find((p) => p.license === 'Apache-2.0');
const apacheText = apache ? texts(apache.dir, LICENSE_FILE)[0] : undefined;

const sorted = [...packages.values()].sort((a, b) =>
  a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
);
const where = (p: Pkg) =>
  p.in.has('server') && p.in.has('web')
    ? 'server and web app'
    : p.in.has('web')
      ? 'web app'
      : 'server';
const lines: string[] = [
  'THIRD-PARTY NOTICES',
  '',
  'ManQI is licensed under the MIT License (see LICENSE). A ManQI release also contains the',
  'third-party software listed below, each under its own license, whose text follows. "server"',
  'is the Docker image and native installs (node_modules); "web app" is the browser app in',
  'dist/web. Generated by `npm run licenses` (DECISIONS B-111); do not edit by hand.',
  '',
  'The Docker image also contains Node.js and Debian system packages, including the PostgreSQL',
  'client tools. They come with the base image and keep their own notices (in the image under',
  '/usr/share/doc); they are separate programs, not part of ManQI (DECISIONS B-17 point 4).',
  '',
  `Packages: ${sorted.length}`,
  '',
];
for (const p of sorted) lines.push(`- ${p.name} ${p.version} (${p.license}; ${where(p)})`);
for (const e of EMBEDDED)
  lines.push(`- ${e.name} (${e.license}; ${e.in === 'web' ? 'web app' : 'server'})`);
for (const p of sorted) {
  lines.push(
    '',
    '='.repeat(78),
    `${p.name} ${p.version}`,
    `License: ${p.license}`,
    '='.repeat(78),
    '',
  );
  const license = texts(p.dir, LICENSE_FILE);
  lines.push(license.length > 0 ? license.join('\n\n') : withoutLicenseFile(p));
  for (const notice of texts(p.dir, NOTICE_FILE)) lines.push('', 'NOTICE:', '', notice);
}
for (const e of EMBEDDED) {
  lines.push(
    '',
    '='.repeat(78),
    e.name,
    `License: ${e.license}`,
    `Source: ${e.source}`,
    '='.repeat(78),
    '',
  );
  lines.push(apacheText ?? 'Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0');
}
const notices = `${lines.join('\n')}\n`;

if (problems.length > 0) {
  process.stderr.write(
    `Licenses not allowed by DECISIONS B-17:\n${problems.map((p) => `- ${p}\n`).join('')}`,
  );
  process.exit(1);
}
const counts = `${sorted.length} packages (${sorted.filter((p) => p.in.has('server')).length} server, ${sorted.filter((p) => p.in.has('web')).length} web app), all allowed`;
if (opts.check) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== notices) {
    process.stderr.write(
      'THIRD_PARTY_NOTICES is out of date: run `npm run licenses` and commit it.\n',
    );
    process.exit(1);
  }
  process.stdout.write(`${counts}; THIRD_PARTY_NOTICES is up to date.\n`);
} else {
  writeFileSync(OUT, notices);
  process.stdout.write(`${counts}; wrote THIRD_PARTY_NOTICES.\n`);
}
