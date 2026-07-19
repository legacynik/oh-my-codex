import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from 'fs';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import { codexHome } from '../utils/paths.js';
import {
  DEFAULT_WIKI_CONFIG,
  type WikiConfig,
  type WikiWriteMode,
} from './types.js';

function normalizeWikiRoot(value: unknown): string {
  if (value === undefined) return DEFAULT_WIKI_CONFIG.root;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('wiki.root must be a non-empty project-relative path');
  }

  const root = value.trim();
  if (root.includes('\0')) {
    throw new Error('wiki.root must not contain a NUL byte');
  }
  if (isAbsolute(root)) {
    throw new Error('wiki.root must be project-relative');
  }
  return root;
}

function normalizeWriteMode(value: unknown): WikiWriteMode {
  if (value === undefined) return DEFAULT_WIKI_CONFIG.writeMode;
  if (value === 'read-write' || value === 'read-only') return value;
  throw new Error('wiki.writeMode must be "read-write" or "read-only"');
}

function optionalBoolean(
  wiki: Partial<Record<keyof WikiConfig, unknown>>,
  key: 'enabled' | 'autoCapture' | 'feedProjectMemoryOnStart' | 'recursive',
): boolean {
  const value = wiki[key];
  if (value === undefined) return DEFAULT_WIKI_CONFIG[key];
  if (typeof value !== 'boolean') throw new Error(`wiki.${key} must be a boolean`);
  return value;
}

function optionalNumber(
  wiki: Partial<Record<keyof WikiConfig, unknown>>,
  key: 'maxContextLines' | 'staleDays' | 'maxPageSize',
): number {
  const value = wiki[key];
  if (value === undefined) return DEFAULT_WIKI_CONFIG[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`wiki.${key} must be a finite number`);
  }
  return value;
}

function normalizeWikiConfig(value: unknown): WikiConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('wiki config must be an object');
  }

  const wiki = value as Partial<Record<keyof WikiConfig, unknown>>;
  return {
    enabled: optionalBoolean(wiki, 'enabled'),
    autoCapture: optionalBoolean(wiki, 'autoCapture'),
    maxContextLines: optionalNumber(wiki, 'maxContextLines'),
    staleDays: optionalNumber(wiki, 'staleDays'),
    maxPageSize: optionalNumber(wiki, 'maxPageSize'),
    feedProjectMemoryOnStart: optionalBoolean(wiki, 'feedProjectMemoryOnStart'),
    root: normalizeWikiRoot(wiki.root),
    recursive: optionalBoolean(wiki, 'recursive'),
    writeMode: normalizeWriteMode(wiki.writeMode),
  };
}

export function loadWikiConfig(projectRoot: string): WikiConfig {
  const root = resolveWikiProjectRoot(projectRoot);
  const candidates = [
    join(root, '.omx-config.json'),
    join(codexHome(), '.omx-config.json'),
  ];

  for (const [index, path] of candidates.entries()) {
    if (!existsSync(path)) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    } catch (error) {
      if (index === 0) {
        throw new Error(`Invalid project wiki config at ${path}: ${(error as Error).message}`);
      }
      // A malformed user fallback must not override a valid/default project policy.
      continue;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (index === 0) throw new Error(`Invalid project wiki config at ${path}: root must be an object`);
      continue;
    }
    const record = parsed as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, 'wiki')) {
      try {
        return normalizeWikiConfig(record.wiki);
      } catch (error) {
        if (index === 0) {
          throw new Error(`Invalid project wiki config at ${path}: ${(error as Error).message}`);
        }
      }
    }
  }

  return { ...DEFAULT_WIKI_CONFIG };
}

export function resolveConfiguredWikiDir(projectRoot: string): string {
  const resolvedProjectRoot = resolveWikiProjectRoot(projectRoot);
  const config = loadWikiConfig(resolvedProjectRoot);
  const wikiDir = resolve(resolvedProjectRoot, config.root);
  assertProjectContainedPath(resolvedProjectRoot, wikiDir);
  return wikiDir;
}

export function assertProjectContainedPath(projectRoot: string, target: string): void {
  const resolvedProjectRoot = resolveWikiProjectRoot(projectRoot);
  const realProjectRoot = realpathSync(resolvedProjectRoot);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedProjectRoot, resolvedTarget);

  if (
    rel === ''
    || rel.startsWith('..')
    || isAbsolute(rel)
    || !resolvedTarget.startsWith(`${resolvedProjectRoot}${sep}`)
  ) {
    throw new Error('wiki.root must stay within the project root');
  }

  let current = resolvedProjectRoot;
  for (const component of rel.split(sep)) {
    current = join(current, component);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`Wiki path must not contain symlinks: ${relative(resolvedProjectRoot, current)}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }

  if (existsSync(resolvedTarget)) {
    const realTarget = realpathSync(resolvedTarget);
    const realRel = relative(realProjectRoot, realTarget);
    if (
      realRel === ''
      || realRel.startsWith('..')
      || isAbsolute(realRel)
      || !realTarget.startsWith(`${realProjectRoot}${sep}`)
    ) {
      throw new Error('Wiki path must resolve within the project root');
    }
  }
}

export function wikiRootDisplayPath(projectRoot: string): string {
  return loadWikiConfig(projectRoot).root.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function resolveWikiProjectRoot(start: string): string {
  const initial = resolve(start);
  const ancestors: string[] = [];
  let current = initial;

  while (true) {
    ancestors.push(current);
    const parent = resolve(current, '..');
    if (parent === current) break;
    current = parent;
  }

  const gitRoot = ancestors.find((candidate) => existsSync(join(candidate, '.git')));
  if (gitRoot) return gitRoot;

  const configRoot = ancestors.find((candidate) => existsSync(join(candidate, '.omx-config.json')));
  return configRoot ?? initial;
}
