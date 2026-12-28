import { accessSync, constants, existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { ClientDetection } from '../types.js';

export function findBinaryOnPath(binary: string, pathEnv = process.env.PATH ?? ''): string | undefined {
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, binary + ext);
      try {
        accessSync(candidate, isWin ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // continue
      }
    }
  }
  return undefined;
}

export function detectByBinaryOrPaths(
  binary: string | undefined,
  paths: string[],
  pathEnv?: string,
): ClientDetection {
  if (binary) {
    const found = findBinaryOnPath(binary, pathEnv);
    if (found) {
      return { installed: true, reason: `found ${found}` };
    }
  }
  for (const p of paths) {
    if (existsSync(p)) {
      return { installed: true, reason: `found ${p}` };
    }
  }
  return { installed: false };
}
