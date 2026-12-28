import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from 'jsonc-parser';

export function resolveHomeDir(override?: string): string {
  return override || process.env.HOME || homedir();
}

export function expandHome(filePath: string, homeDir: string): string {
  if (filePath === '~') return homeDir;
  if (filePath.startsWith('~/')) return join(homeDir, filePath.slice(2));
  return resolve(filePath);
}

export function ensureDir(dirPath: string, mode?: number): void {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true, ...(mode !== undefined ? { mode } : {}) });
  }
}

export function backupFile(filePath: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, '')
    .replace(/\..+$/, '');
  const backupPath = `${filePath}.adaption-backup-${stamp}`;
  copyFileSync(filePath, backupPath);
  return backupPath;
}

const MAX_SYMLINK_DEPTH = 40;

function resolveWriteTarget(filePath: string): string {
  let current = resolve(filePath);
  for (let i = 0; i < MAX_SYMLINK_DEPTH; i++) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return current;
      }
      throw err;
    }
    if (!stat.isSymbolicLink()) {
      return current;
    }
    const linkTarget = readlinkSync(current);
    const parent = dirname(current);
    let realParent = parent;
    try {
      realParent = realpathSync(parent);
    } catch {
      // Parent directory may not exist yet; resolve relative to parent as-is.
    }
    current = resolve(realParent, linkTarget);
  }
  const err = new Error(
    `Too many levels of symbolic links while resolving ${filePath}`,
  ) as NodeJS.ErrnoException;
  err.code = 'ELOOP';
  throw err;
}

export function atomicWriteFile(
  filePath: string,
  content: string,
  options: { mode?: number; backup?: boolean; dryRun?: boolean } = {},
): { backupPath?: string } {
  if (options.dryRun) {
    return {};
  }
  const targetPath = resolveWriteTarget(filePath);
  ensureDir(dirname(targetPath));

  let existingMode: number | undefined;
  let targetExists = false;
  try {
    existingMode = statSync(targetPath).mode & 0o777;
    targetExists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const effectiveMode = options.mode ?? existingMode;
  const backupPath = options.backup && targetExists ? backupFile(filePath) : undefined;
  const tmpPath = `${targetPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;

  try {
    writeFileSync(tmpPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      ...(effectiveMode !== undefined ? { mode: effectiveMode } : {}),
    });
    if (effectiveMode !== undefined) {
      chmodSync(tmpPath, effectiveMode);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      rmSync(tmpPath, { force: true });
    }
    throw err;
  }
  return { backupPath };
}

function parseJsoncContent<T>(raw: string, filePath: string): T {
  const errors: ParseError[] = [];
  const data = parseJsonc(raw, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  }) as T | undefined;
  if (errors.length > 0 || !data || typeof data !== 'object') {
    throw new Error(`Could not parse JSON/JSONC file ${filePath}`);
  }
  return data;
}

function hasJsonPath(doc: unknown, jsonPath: (string | number)[]): boolean {
  if (jsonPath.length === 0) return doc !== undefined;
  let current: unknown = doc;
  for (const segment of jsonPath) {
    if (current === null || typeof current !== 'object') {
      return false;
    }
    if (Array.isArray(current)) {
      if (typeof segment !== 'number' || segment < 0 || segment >= current.length) {
        return false;
      }
      current = current[segment];
    } else {
      const record = current as Record<string, unknown>;
      const key = String(segment);
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        return false;
      }
      current = record[key];
    }
  }
  return current !== undefined;
}

export function readJsoncFile<T = Record<string, unknown>>(filePath: string): {
  raw: string;
  data: T;
  exists: boolean;
} {
  if (!existsSync(filePath)) {
    return { raw: '{}', data: {} as T, exists: false };
  }
  const raw = readFileSync(filePath, 'utf8');
  if (!raw.trim()) {
    return { raw: '{}', data: {} as T, exists: true };
  }
  const data = parseJsoncContent<T>(raw, filePath);
  return { raw, data, exists: true };
}

/**
 * Sets or deletes (when value === undefined) a nested key in a JSON/JSONC file,
 * preserving existing comments and sibling formatting whenever possible.
 */
export function updateJsoncPath(
  filePath: string,
  jsonPath: (string | number)[],
  value: unknown,
  options: { dryRun?: boolean; backup?: boolean; mode?: number; initialContent?: Record<string, unknown> } = {},
): { backupPath?: string; changed: boolean } {
  const fileExists = existsSync(filePath);
  let raw: string;
  let parsedData: unknown = {};

  if (fileExists) {
    raw = readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      raw = JSON.stringify(options.initialContent ?? {}, null, 2) + '\n';
    } else {
      parsedData = parseJsoncContent<unknown>(raw, filePath);
    }
  } else {
    if (value === undefined) return { changed: false };
    raw = JSON.stringify(options.initialContent ?? {}, null, 2) + '\n';
  }

  const edits = modify(raw, jsonPath, value, {
    formattingOptions: {
      insertSpaces: true,
      tabSize: 2,
      eol: '\n',
    },
  });
  const next = applyEdits(raw, edits);
  const normalizedNext = next.endsWith('\n') ? next : next + '\n';
  if (fileExists && (edits.length === 0 || normalizedNext === raw)) {
    return { changed: false };
  }
  const shouldBackup =
    options.backup !== false && fileExists && value !== undefined && !hasJsonPath(parsedData, jsonPath);
  const { backupPath } = atomicWriteFile(filePath, normalizedNext, {
    dryRun: options.dryRun,
    backup: shouldBackup,
    mode: options.mode,
  });
  return { backupPath, changed: true };
}

export function maskApiKey(key: string): string {
  if (key.length <= 10) return '****';
  return `${key.slice(0, 8)}...****${key.slice(-4)}`;
}
