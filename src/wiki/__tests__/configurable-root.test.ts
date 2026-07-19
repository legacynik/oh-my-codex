import { afterEach, beforeEach, describe, it } from 'node:test';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { expect } from './test-helpers.js';
import {
  appendLog,
  ensureWikiDir,
  getWikiDir,
  isWikiReadOnly,
  listPages,
  readPage,
  serializePage,
  updateIndexUnsafe,
  writePage,
} from '../storage.js';
import { lintWiki } from '../lint.js';
import { queryWiki } from '../query.js';
import {
  onPostCompact,
  onSessionEnd,
  onSessionStart,
} from '../lifecycle.js';
import { WIKI_SCHEMA_VERSION, type WikiPage } from '../types.js';

function page(filename: string, title: string): WikiPage {
  return {
    filename,
    frontmatter: {
      title,
      tags: ['configurable-root'],
      created: '2026-07-19T00:00:00.000Z',
      updated: '2026-07-19T00:00:00.000Z',
      sources: [],
      links: [],
      category: 'reference',
      confidence: 'high',
      schemaVersion: WIKI_SCHEMA_VERSION,
    },
    content: `\n# ${title}\n\nSearchable configurable wiki content.\n`,
  };
}

describe('configurable wiki root', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wiki-configurable-root-'));
  });

  afterEach(async () => {
    await fsp.rm(tempDir, { recursive: true, force: true });
  });

  function configure(
    wiki: Record<string, unknown>,
  ): void {
    fs.writeFileSync(
      path.join(tempDir, '.omx-config.json'),
      JSON.stringify({ wiki }),
      'utf8',
    );
  }

  it('keeps the existing omx_wiki non-recursive default', () => {
    const wikiDir = path.join(tempDir, 'omx_wiki');
    fs.mkdirSync(path.join(wikiDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(wikiDir, 'root.md'), serializePage(page('root.md', 'Root')));
    fs.writeFileSync(path.join(wikiDir, 'nested', 'page.md'), serializePage(page('nested/page.md', 'Nested')));

    expect(getWikiDir(tempDir)).toBe(wikiDir);
    expect(listPages(tempDir)).toEqual(['root.md']);
  });

  it('reads a configured recursive .wiki tree with stable relative paths', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    const wikiDir = path.join(tempDir, '.wiki');
    fs.mkdirSync(path.join(wikiDir, 'zeta'), { recursive: true });
    fs.mkdirSync(path.join(wikiDir, 'alpha'), { recursive: true });
    fs.writeFileSync(path.join(wikiDir, 'zeta', 'page.md'), serializePage(page('zeta/page.md', 'Zeta')));
    fs.writeFileSync(path.join(wikiDir, 'alpha', 'page.md'), serializePage(page('alpha/page.md', 'Alpha')));
    fs.writeFileSync(path.join(tempDir, 'outside.md'), serializePage(page('outside.md', 'Outside')));
    fs.symlinkSync(path.join(tempDir, 'outside.md'), path.join(wikiDir, 'alpha', 'outside.md'));
    fs.writeFileSync(path.join(wikiDir, 'index.md'), '# Existing index\n');

    expect(getWikiDir(tempDir)).toBe(wikiDir);
    expect(isWikiReadOnly(tempDir)).toBe(true);
    expect(listPages(tempDir)).toEqual(['alpha/page.md', 'zeta/page.md']);
    expect(readPage(tempDir, 'alpha/page.md')?.frontmatter.title).toBe('Alpha');
  });

  it('resolves project config from nested working directories', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    fs.writeFileSync(path.join(tempDir, '.git'), 'gitdir: /tmp/example.git/worktrees/example\n');
    const nestedCwd = path.join(tempDir, 'packages', 'agent');
    const wikiDir = path.join(tempDir, '.wiki');
    fs.mkdirSync(nestedCwd, { recursive: true });
    fs.mkdirSync(path.join(wikiDir, 'nested'), { recursive: true });
    fs.writeFileSync(
      path.join(wikiDir, 'nested', 'page.md'),
      serializePage(page('nested/page.md', 'Nested CWD')),
    );

    expect(getWikiDir(nestedCwd)).toBe(wikiDir);
    expect(listPages(nestedCwd)).toEqual(['nested/page.md']);
    expect(onSessionStart({ cwd: nestedCwd }).additionalContext).toContain('1 pages at .wiki/');
  });

  it('anchors nested working directories to the repository marker before nested configs', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    fs.writeFileSync(path.join(tempDir, '.git'), 'gitdir: /tmp/example.git/worktrees/example\n');
    const nestedCwd = path.join(tempDir, 'packages', 'agent');
    fs.mkdirSync(path.join(nestedCwd, 'omx_wiki'), { recursive: true });
    fs.writeFileSync(
      path.join(nestedCwd, '.omx-config.json'),
      JSON.stringify({ wiki: { root: 'omx_wiki', writeMode: 'read-write' } }),
      'utf8',
    );
    fs.mkdirSync(path.join(tempDir, '.wiki'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, '.wiki', 'root-policy.md'),
      serializePage(page('root-policy.md', 'Root Policy')),
    );

    expect(getWikiDir(nestedCwd)).toBe(path.join(tempDir, '.wiki'));
    expect(isWikiReadOnly(nestedCwd)).toBe(true);
    expect(listPages(nestedCwd)).toEqual(['root-policy.md']);
  });

  it('rejects configured roots that escape the project', () => {
    configure({ root: '../shared-wiki', recursive: true });
    expect(() => getWikiDir(tempDir)).toThrow('wiki.root must stay within the project root');

    configure({ root: path.resolve(tempDir, '..', 'absolute-wiki'), recursive: true });
    expect(() => getWikiDir(tempDir)).toThrow('wiki.root must be project-relative');
  });

  it('fails closed on malformed project config', () => {
    fs.writeFileSync(path.join(tempDir, '.omx-config.json'), '{"wiki":', 'utf8');

    expect(() => getWikiDir(tempDir)).toThrow('Invalid project wiki config');
    expect(onSessionStart({ cwd: tempDir })).toEqual({});
    expect(fs.existsSync(path.join(tempDir, 'omx_wiki'))).toBe(false);
  });

  it('fails closed on semantically invalid project config fields', () => {
    for (const wiki of [
      'read-only',
      { recursive: 'true' },
      { enabled: 1 },
      { maxPageSize: '10240' },
    ]) {
      fs.writeFileSync(
        path.join(tempDir, '.omx-config.json'),
        JSON.stringify({ wiki }),
        'utf8',
      );
      expect(() => getWikiDir(tempDir)).toThrow('Invalid project wiki config');
      expect(onSessionStart({ cwd: tempDir })).toEqual({});
      expect(fs.existsSync(path.join(tempDir, 'omx_wiki'))).toBe(false);
    }
  });

  it('rejects a symlinked configured root or intermediate directory', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-outside-'));
    try {
      fs.mkdirSync(path.join(outside, 'wiki'), { recursive: true });
      fs.writeFileSync(
        path.join(outside, 'wiki', 'leak.md'),
        serializePage(page('leak.md', 'Outside Leak')),
      );

      configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
      fs.symlinkSync(path.join(outside, 'wiki'), path.join(tempDir, '.wiki'));
      expect(() => listPages(tempDir)).toThrow('Wiki path must not contain symlinks');

      fs.unlinkSync(path.join(tempDir, '.wiki'));
      fs.symlinkSync(outside, path.join(tempDir, 'linked'));
      configure({ root: 'linked/wiki', recursive: true, writeMode: 'read-only' });
      expect(() => listPages(tempDir)).toThrow('Wiki path must not contain symlinks');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('does not read a symlinked Markdown page', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    const wikiDir = path.join(tempDir, '.wiki');
    const outside = path.join(tempDir, 'outside.md');
    fs.mkdirSync(wikiDir, { recursive: true });
    fs.writeFileSync(outside, serializePage(page('outside.md', 'Outside')));
    fs.symlinkSync(outside, path.join(wikiDir, 'leak.md'));

    expect(listPages(tempDir)).toEqual([]);
    expect(readPage(tempDir, 'leak.md')).toBe(null);
  });

  it('rejects symlinked reserved files and lock paths without reading outside content', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-write' });
    const wikiDir = path.join(tempDir, '.wiki');
    const outside = path.join(tempDir, 'outside.txt');
    fs.mkdirSync(wikiDir, { recursive: true });
    fs.writeFileSync(outside, 'SECRET_SENTINEL', 'utf8');

    fs.symlinkSync(outside, path.join(wikiDir, 'log.md'));
    expect(() => appendLog(tempDir, {
      timestamp: '2026-07-19T00:00:00.000Z',
      operation: 'query',
      pagesAffected: [],
      summary: 'must not read outside',
    })).toThrow('Wiki log path is unsafe');
    expect(fs.readFileSync(outside, 'utf8')).toBe('SECRET_SENTINEL');

    fs.unlinkSync(path.join(wikiDir, 'log.md'));
    fs.symlinkSync(outside, path.join(wikiDir, 'index.md'));
    expect(() => updateIndexUnsafe(tempDir)).toThrow('Wiki index path is unsafe');
    expect(fs.readFileSync(outside, 'utf8')).toBe('SECRET_SENTINEL');

    fs.unlinkSync(path.join(wikiDir, 'index.md'));
    fs.symlinkSync(outside, path.join(wikiDir, '.wiki-lock.lock'));
    expect(() => appendLog(tempDir, {
      timestamp: '2026-07-19T00:00:00.000Z',
      operation: 'query',
      pagesAffected: [],
      summary: 'must not follow lock',
    })).toThrow('Wiki path must not contain symlinks');
  });

  it('blocks every storage mutation in read-only mode', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    const wikiDir = path.join(tempDir, '.wiki');
    fs.mkdirSync(wikiDir, { recursive: true });
    fs.writeFileSync(path.join(wikiDir, 'page.md'), serializePage(page('page.md', 'Page')));

    expect(() => ensureWikiDir(tempDir)).toThrow('Wiki is configured read-only');
    expect(() => writePage(tempDir, page('new.md', 'New'))).toThrow('Wiki is configured read-only');
    expect(() => appendLog(tempDir, {
      timestamp: '2026-07-19T00:00:00.000Z',
      operation: 'query',
      pagesAffected: [],
      summary: 'must not write',
    })).toThrow('Wiki is configured read-only');
    expect(() => updateIndexUnsafe(tempDir)).toThrow('Wiki is configured read-only');
  });

  it('keeps query and lint byte-stable in read-only mode', () => {
    configure({ root: '.wiki', recursive: true, writeMode: 'read-only' });
    const wikiDir = path.join(tempDir, '.wiki');
    fs.mkdirSync(path.join(wikiDir, 'nested'), { recursive: true });
    const pagePath = path.join(wikiDir, 'nested', 'page.md');
    fs.writeFileSync(pagePath, serializePage(page('nested/page.md', 'Searchable')));
    const before = fs.readFileSync(pagePath);

    expect(queryWiki(tempDir, 'searchable')).toHaveLength(1);
    expect(lintWiki(tempDir).stats.totalPages).toBe(1);

    expect(fs.readFileSync(pagePath)).toEqual(before);
    expect(fs.existsSync(path.join(wikiDir, 'log.md'))).toBe(false);
    expect(fs.existsSync(path.join(wikiDir, 'index.md'))).toBe(false);
  });

  it('keeps lifecycle hooks non-mutating and removes write nudges in read-only mode', () => {
    configure({
      root: '.wiki',
      recursive: true,
      writeMode: 'read-only',
      autoCapture: true,
      feedProjectMemoryOnStart: true,
    });
    const wikiDir = path.join(tempDir, '.wiki');
    fs.mkdirSync(path.join(wikiDir, 'nested'), { recursive: true });
    const pagePath = path.join(wikiDir, 'nested', 'page.md');
    fs.writeFileSync(pagePath, serializePage(page('nested/page.md', 'Lifecycle')));
    const before = fs.readFileSync(pagePath);

    expect(onSessionStart({ cwd: tempDir }).additionalContext).toContain('1 pages at .wiki/');
    expect(onSessionEnd({ cwd: tempDir, session_id: 'session-12345678' })).toEqual({ continue: true });
    expect(onPostCompact({ cwd: tempDir }).additionalContext).toContain('read-only');

    expect(fs.readFileSync(pagePath)).toEqual(before);
    expect(fs.readdirSync(wikiDir)).toEqual(['nested']);
  });
});
