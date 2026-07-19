/**
 * Wiki Storage
 *
 * File I/O layer for the OMX wiki knowledge base.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { omxLegacyWikiDir } from '../utils/paths.js';
import {
  assertProjectContainedPath,
  loadWikiConfig,
  resolveConfiguredWikiDir,
  resolveWikiProjectRoot,
} from './config.js';
import {
  type WikiLogEntry,
  type WikiPage,
  type WikiPageFrontmatter,
  WIKI_SCHEMA_VERSION,
} from './types.js';

const INDEX_FILE = 'index.md';
const LOG_FILE = 'log.md';
const ENVIRONMENT_FILE = 'environment.md';
const RESERVED_FILES = new Set([INDEX_FILE, LOG_FILE, ENVIRONMENT_FILE]);

function atomicWriteFileSync(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, path);
}

function lockPathFor(path: string): string {
  return `${path}.lock`;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withFileLockSync<T>(
  lockPath: string,
  fn: () => T,
  options: { timeoutMs?: number; retryDelayMs?: number } = {},
): T {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const retryDelayMs = options.retryDelayMs ?? 50;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      mkdirSync(lockPath, { recursive: false });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring wiki lock at ${lockPath}`);
      }
      sleepSync(retryDelayMs);
    }
  }

  try {
    return fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}

export function getWikiDir(root: string): string {
  return resolveConfiguredWikiDir(root);
}

export function getLegacyWikiDir(root: string): string {
  const projectRoot = resolveWikiProjectRoot(root);
  const legacyDir = omxLegacyWikiDir(projectRoot);
  assertProjectContainedPath(projectRoot, legacyDir);
  return legacyDir;
}

export function isLegacyWikiFallbackActive(root: string): boolean {
  const config = loadWikiConfig(root);
  return config.root === 'omx_wiki'
    && !existsSync(getWikiDir(root))
    && existsSync(getLegacyWikiDir(root));
}


export function hasReadableWiki(root: string): boolean {
  return existsSync(getWikiDir(root)) || existsSync(getLegacyWikiDir(root));
}

function getReadableWikiDir(root: string): string {
  if (isLegacyWikiFallbackActive(root)) return getLegacyWikiDir(root);
  return getWikiDir(root);
}

export function isWikiReadOnly(root: string): boolean {
  return loadWikiConfig(root).writeMode === 'read-only';
}

function assertWikiWritable(root: string): void {
  if (isWikiReadOnly(root)) {
    throw new Error('Wiki is configured read-only');
  }
}

export function ensureWikiDir(root: string): string {
  assertWikiWritable(root);
  const wikiDir = getWikiDir(root);
  mkdirSync(wikiDir, { recursive: true });
  return wikiDir;
}

export function withWikiLock<T>(root: string, fn: () => T): T {
  const wikiDir = ensureWikiDir(root);
  const lockPath = lockPathFor(join(wikiDir, '.wiki-lock'));
  assertProjectContainedPath(root, lockPath);
  return withFileLockSync(lockPath, fn, {
    timeoutMs: 5_000,
    retryDelayMs: 50,
  });
}

export function parseFrontmatter(raw: string): { frontmatter: WikiPageFrontmatter; content: string } | null {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return null;

  const yamlBlock = match[1];
  const content = match[2];

  try {
    const fm = parseSimpleYaml(yamlBlock);
    return {
      frontmatter: {
        title: String(fm.title || ''),
        tags: parseYamlArray(fm.tags),
        created: String(fm.created || new Date().toISOString()),
        updated: String(fm.updated || new Date().toISOString()),
        sources: parseYamlArray(fm.sources),
        links: parseYamlArray(fm.links),
        category: (fm.category || 'reference') as WikiPageFrontmatter['category'],
        confidence: (fm.confidence || 'medium') as WikiPageFrontmatter['confidence'],
        schemaVersion: Number(fm.schemaVersion) || WIKI_SCHEMA_VERSION,
      },
      content,
    };
  } catch {
    return null;
  }
}

function parseSimpleYaml(yaml: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of yaml.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let value = line.slice(colonIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value
        .slice(1, -1)
        .replace(/\\(\\|"|n|r)/g, (_, ch) => {
          if (ch === 'n') return '\n';
          if (ch === 'r') return '\r';
          return ch;
        });
    }
    if (key) result[key] = value;
  }
  return result;
}

function parseYamlArray(value: string | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((entry) =>
        entry
          .trim()
          .replace(/^["']|["']$/g, '')
          .replace(/\\(\\|"|n|r)/g, (_, ch) => {
            if (ch === 'n') return '\n';
            if (ch === 'r') return '\r';
            return ch;
          }),
      )
      .filter(Boolean);
  }
  return trimmed ? [trimmed] : [];
}

function escapeYaml(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

export function serializePage(page: WikiPage): string {
  const fm = page.frontmatter;
  const yaml = [
    `title: "${escapeYaml(fm.title)}"`,
    `tags: [${fm.tags.map((tag) => `"${escapeYaml(tag)}"`).join(', ')}]`,
    `created: ${fm.created}`,
    `updated: ${fm.updated}`,
    `sources: [${fm.sources.map((source) => `"${escapeYaml(source)}"`).join(', ')}]`,
    `links: [${fm.links.map((link) => `"${escapeYaml(link)}"`).join(', ')}]`,
    `category: ${fm.category}`,
    `confidence: ${fm.confidence}`,
    `schemaVersion: ${fm.schemaVersion}`,
  ].join('\n');

  return `---\n${yaml}\n---\n${page.content}`;
}

function safeWikiPath(root: string, wikiDir: string, filename: string): string | null {
  const recursive = loadWikiConfig(root).recursive;
  if (
    filename.includes('\0')
    || isAbsolute(filename)
    || filename.includes('\\')
    || (!recursive && filename.includes('/'))
  ) {
    return null;
  }
  const normalizedFilename = filename.replace(/\/+/g, '/');
  const filePath = join(wikiDir, normalizedFilename);
  const resolved = resolve(filePath);
  const resolvedWikiDir = resolve(wikiDir);
  const rel = relative(resolvedWikiDir, resolved);
  if (
    rel === ''
    || rel.startsWith('..')
    || isAbsolute(rel)
    || (resolved !== resolvedWikiDir && !resolved.startsWith(`${resolvedWikiDir}${sep}`))
  ) {
    return null;
  }
  try {
    assertProjectContainedPath(root, filePath);
  } catch {
    return null;
  }
  return filePath;
}


export function readCanonicalPage(root: string, filename: string): WikiPage | null {
  const wikiDir = getWikiDir(root);
  const filePath = safeWikiPath(root, wikiDir, filename);
  if (!filePath || !existsSync(filePath)) return null;

  try {
    const parsed = parseFrontmatter(readFileSync(filePath, 'utf8'));
    if (!parsed) return null;
    return {
      filename,
      frontmatter: parsed.frontmatter,
      content: parsed.content,
    };
  } catch {
    return null;
  }
}

export function readPage(root: string, filename: string): WikiPage | null {
  const wikiDir = getReadableWikiDir(root);
  const filePath = safeWikiPath(root, wikiDir, filename);
  if (!filePath || !existsSync(filePath)) return null;

  try {
    const parsed = parseFrontmatter(readFileSync(filePath, 'utf8'));
    if (!parsed) return null;
    return {
      filename,
      frontmatter: parsed.frontmatter,
      content: parsed.content,
    };
  } catch {
    return null;
  }
}

export function listPages(root: string): string[] {
  const wikiDir = getReadableWikiDir(root);
  if (!existsSync(wikiDir)) return [];
  return listMarkdownPages(wikiDir, loadWikiConfig(root).recursive);
}

export function readAllPages(root: string): WikiPage[] {
  return listPages(root)
    .map((filename) => readPage(root, filename))
    .filter((page): page is WikiPage => page !== null);
}

function listCanonicalPages(root: string): string[] {
  const wikiDir = getWikiDir(root);
  if (!existsSync(wikiDir)) return [];
  return listMarkdownPages(wikiDir, loadWikiConfig(root).recursive);
}

function listMarkdownPages(wikiDir: string, recursive: boolean): string[] {
  const pages: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolutePath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) walk(absolutePath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

      const relativePath = relative(wikiDir, absolutePath).split(sep).join('/');
      if (!relativePath.includes('/') && RESERVED_FILES.has(relativePath)) continue;
      pages.push(relativePath);
    }
  };

  walk(wikiDir);
  return pages.sort();
}

function readAllCanonicalPages(root: string): WikiPage[] {
  return listCanonicalPages(root)
    .map((filename) => readCanonicalPage(root, filename))
    .filter((page): page is WikiPage => page !== null);
}

export function readIndex(root: string): string | null {
  const wikiDir = getReadableWikiDir(root);
  const indexPath = safeWikiPath(root, wikiDir, INDEX_FILE);
  if (!indexPath) return null;
  return existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : null;
}

export function readLog(root: string): string | null {
  const wikiDir = getReadableWikiDir(root);
  const logPath = safeWikiPath(root, wikiDir, LOG_FILE);
  if (!logPath) return null;
  return existsSync(logPath) ? readFileSync(logPath, 'utf8') : null;
}

export function writePageUnsafe(root: string, page: WikiPage, options: { allowReserved?: boolean } = {}): void {
  assertWikiWritable(root);
  if (!options.allowReserved && RESERVED_FILES.has(page.filename)) {
    throw new Error(`Cannot write to reserved wiki file: ${page.filename}`);
  }
  const wikiDir = ensureWikiDir(root);
  const filePath = safeWikiPath(root, wikiDir, page.filename);
  if (!filePath) throw new Error(`Invalid wiki page filename: ${page.filename}`);
  atomicWriteFileSync(filePath, serializePage(page));
}

export function deletePageUnsafe(root: string, filename: string): boolean {
  assertWikiWritable(root);
  if (RESERVED_FILES.has(filename)) {
    return false;
  }
  const wikiDir = getWikiDir(root);
  const filePath = safeWikiPath(root, wikiDir, filename);
  if (!filePath || !existsSync(filePath)) return false;
  unlinkSync(filePath);
  return true;
}

export function updateIndexUnsafe(root: string): void {
  assertWikiWritable(root);
  const pages = readAllCanonicalPages(root);
  const byCategory = new Map<string, WikiPage[]>();

  for (const page of pages) {
    const category = page.frontmatter.category;
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category)?.push(page);
  }

  const lines: string[] = [
    '# Wiki Index',
    '',
    `> ${pages.length} pages | Last updated: ${new Date().toISOString()}`,
    '',
  ];

  for (const category of [...byCategory.keys()].sort()) {
    lines.push(`## ${category}`);
    lines.push('');
    for (const page of byCategory.get(category) ?? []) {
      const summaryLine = page.content.split('\n').find((line) => line.trim().length > 0)?.trim() || '';
      const summary = summaryLine.length > 80 ? `${summaryLine.slice(0, 77)}...` : summaryLine;
      lines.push(`- [${page.frontmatter.title}](${page.filename}) — ${summary}`);
    }
    lines.push('');
  }

  const wikiDir = ensureWikiDir(root);
  const indexPath = safeWikiPath(root, wikiDir, INDEX_FILE);
  if (!indexPath) throw new Error('Wiki index path is unsafe');
  atomicWriteFileSync(indexPath, lines.join('\n'));
}

export function appendLogUnsafe(root: string, entry: WikiLogEntry): void {
  assertWikiWritable(root);
  const wikiDir = ensureWikiDir(root);
  const logPath = safeWikiPath(root, wikiDir, LOG_FILE);
  if (!logPath) throw new Error('Wiki log path is unsafe');
  const existing = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '# Wiki Log\n\n';
  const logLine = `## [${entry.timestamp}] ${entry.operation}\n`
    + `- **Pages:** ${entry.pagesAffected.join(', ') || 'none'}\n`
    + `- **Summary:** ${entry.summary}\n\n`;
  atomicWriteFileSync(logPath, `${existing}${logLine}`);
}

export function writePage(root: string, page: WikiPage, options: { allowReserved?: boolean } = {}): void {
  withWikiLock(root, () => {
    writePageUnsafe(root, page, options);
    updateIndexUnsafe(root);
  });
}

export function deletePage(root: string, filename: string): boolean {
  if (!existsSync(getWikiDir(root))) return false;

  return withWikiLock(root, () => {
    const deleted = deletePageUnsafe(root, filename);
    if (deleted) updateIndexUnsafe(root);
    return deleted;
  });
}

export function appendLog(root: string, entry: WikiLogEntry): void {
  withWikiLock(root, () => {
    appendLogUnsafe(root, entry);
  });
}

export function titleToSlug(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);

  if (!base) {
    let hash = 0;
    for (let index = 0; index < title.length; index += 1) {
      hash = ((hash << 5) - hash + title.charCodeAt(index)) | 0;
    }
    return `page-${Math.abs(hash).toString(16).padStart(8, '0')}.md`;
  }

  return `${base}.md`;
}

export function normalizeWikiPageName(page: string): string {
  return page.endsWith('.md') ? page : `${page}.md`;
}
