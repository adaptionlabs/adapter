import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getApiKeyPath, getBinDir } from './state.js';
import type { AdapterState } from './types.js';
import { atomicWriteFile, ensureDir } from './utils/fs.js';

const BLOCK_START = '# >>> adaption-adapter >>>';
const BLOCK_END = '# <<< adaption-adapter <<<';

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}

export interface WrapperOptions {
  adapterDir: string;
  wrapperName: string;
  targetBinary: string;
  env: Record<string, string>;
  /** Extra arguments placed before user-supplied "$@" */
  args?: string[];
  /** Env var name(s) that should receive the Adaption API key at runtime */
  apiKeyEnvVars: string[];
  dryRun?: boolean;
}

/**
 * Writes an executable POSIX wrapper script in `<adapterDir>/bin/<wrapperName>`.
 *
 * Reads the Adaption API key at launch time from `$ADAPTION_API_KEY` or
 * `<adapterDir>/api-key` (0600), so no raw secret is ever embedded in shell
 * profiles or wrapper scripts.
 *
 * Strips `<adapterDir>/bin` from PATH before resolving `targetBinary`, so
 * aliasing an existing command (e.g. `alias claude=.../claude-adaption`) never
 * loops back onto itself.
 */
export function writeEnvWrapper(options: WrapperOptions): string {
  const binDir = getBinDir(options.adapterDir);
  const wrapperPath = join(binDir, options.wrapperName);
  const keyFile = getApiKeyPath(options.adapterDir);

  const lines: string[] = [
    '#!/usr/bin/env sh',
    '# Managed by adaption-adapter — do not edit by hand.',
    'set -e',
    '',
    `_ADAPTION_BIN_DIR=${shellQuote(binDir)}`,
    `_ADAPTION_KEY_FILE=${shellQuote(keyFile)}`,
    '',
    '# Load API key from env or 0600 key file',
    '_ADAPTION_KEY="${ADAPTION_API_KEY:-}"',
    'if [ -z "$_ADAPTION_KEY" ] && [ -r "$_ADAPTION_KEY_FILE" ]; then',
    '  _ADAPTION_KEY="$(tr -d "\\r\\n" < "$_ADAPTION_KEY_FILE")"',
    'fi',
    'if [ -z "$_ADAPTION_KEY" ]; then',
    '  echo "adaption-adapter: ADAPTION_API_KEY is not set and $_ADAPTION_KEY_FILE was not found." >&2',
    '  exit 1',
    'fi',
    '',
  ];

  for (const envVar of options.apiKeyEnvVars) {
    lines.push(`export ${envVar}="$_ADAPTION_KEY"`);
  }

  for (const [k, v] of Object.entries(options.env)) {
    lines.push(`export ${k}=${shellQuote(v)}`);
  }

  lines.push(
    '',
    '# Remove adaption-adapter bin dir from PATH to prevent recursive resolution',
    '_CLEAN_PATH=""',
    '_OLD_IFS="$IFS"',
    'IFS=":"',
    'for _p in $PATH; do',
    '  [ "$_p" = "$_ADAPTION_BIN_DIR" ] && continue',
    '  if [ -z "$_CLEAN_PATH" ]; then _CLEAN_PATH="$_p"; else _CLEAN_PATH="$_CLEAN_PATH:$_p"; fi',
    'done',
    'IFS="$_OLD_IFS"',
    'export PATH="$_CLEAN_PATH"',
    '',
  );

  const target = shellQuote(options.targetBinary);
  const extraArgs = (options.args ?? []).map(shellQuote).join(' ');
  const execCmd = extraArgs ? `exec ${target} ${extraArgs} "$@"` : `exec ${target} "$@"`;
  lines.push(execCmd, '');

  if (!options.dryRun) {
    ensureDir(binDir, 0o755);
    atomicWriteFile(wrapperPath, lines.join('\n'), { mode: 0o755, backup: false });
  }

  return wrapperPath;
}

export function removeWrapper(wrapperPath: string | undefined, dryRun = false): boolean {
  if (!wrapperPath || !existsSync(wrapperPath)) return false;
  if (!dryRun) rmSync(wrapperPath, { force: true });
  return true;
}

export function getPosixShellScriptPath(adapterDir: string): string {
  return join(adapterDir, 'shell.sh');
}

export function getFishShellScriptPath(adapterDir: string): string {
  return join(adapterDir, 'shell.fish');
}

/**
 * Generates `shell.sh` (zsh/bash) and `shell.fish` containing:
 * - lazy `ADAPTION_API_KEY` export from the 0600 key file (when enabled)
 * - `<adapterDir>/bin` added to PATH
 * - user-configured aliases (e.g. `alias claude=.../bin/claude-adaption`)
 */
export function writeShellIntegrationFiles(
  adapterDir: string,
  state: AdapterState,
  dryRun = false,
): { posixPath: string; fishPath: string } {
  const binDir = getBinDir(adapterDir);
  const keyFile = getApiKeyPath(adapterDir);
  const posixPath = getPosixShellScriptPath(adapterDir);
  const fishPath = getFishShellScriptPath(adapterDir);

  const aliases = Object.values(state.clients)
    .filter((c) => c.aliasName && c.wrapperPath)
    .map((c) => ({ aliasName: c.aliasName!, wrapperPath: c.wrapperPath! }));

  // POSIX (zsh / bash)
  const posix: string[] = [
    '# Managed by adaption-adapter — do not edit by hand.',
    `case ":$PATH:" in *:${shellQuote(binDir)}:*) ;; *) export PATH=${shellQuote(binDir)}":$PATH" ;; esac`,
  ];
  if (state.exportApiKeyInShell) {
    posix.push(
      `if [ -z "\${ADAPTION_API_KEY:-}" ] && [ -r ${shellQuote(keyFile)} ]; then`,
      `  export ADAPTION_API_KEY="$(tr -d '\\r\\n' < ${shellQuote(keyFile)})"`,
      'fi',
    );
  }
  for (const { aliasName, wrapperPath } of aliases) {
    posix.push(`alias ${aliasName}=${shellQuote(wrapperPath)}`);
  }
  posix.push('');

  // Fish
  const fish: string[] = [
    '# Managed by adaption-adapter — do not edit by hand.',
    `fish_add_path -p ${shellQuote(binDir)}`,
  ];
  if (state.exportApiKeyInShell) {
    fish.push(
      `if not set -q ADAPTION_API_KEY; and test -r ${shellQuote(keyFile)}`,
      `  set -gx ADAPTION_API_KEY (string trim < ${shellQuote(keyFile)})`,
      'end',
    );
  }
  for (const { aliasName, wrapperPath } of aliases) {
    fish.push(`alias ${aliasName} ${shellQuote(wrapperPath)}`);
  }
  fish.push('');

  if (!dryRun) {
    ensureDir(adapterDir, 0o700);
    atomicWriteFile(posixPath, posix.join('\n'), { mode: 0o644, backup: false });
    atomicWriteFile(fishPath, fish.join('\n'), { mode: 0o644, backup: false });
  }

  return { posixPath, fishPath };
}

export interface DetectedShell {
  name: 'zsh' | 'bash' | 'fish';
  rcPath: string;
}

export function detectUserShells(homeDir: string, shellEnv = process.env.SHELL ?? ''): DetectedShell[] {
  const results: DetectedShell[] = [];
  const add = (name: 'zsh' | 'bash' | 'fish', rcPath: string) => {
    if (!results.some((r) => r.rcPath === rcPath)) {
      results.push({ name, rcPath });
    }
  };

  if (shellEnv.includes('zsh')) {
    add('zsh', join(homeDir, '.zshrc'));
  } else if (shellEnv.includes('fish')) {
    add('fish', join(homeDir, '.config', 'fish', 'conf.d', 'adaption-adapter.fish'));
  } else if (shellEnv.includes('bash')) {
    const bashRc = existsSync(join(homeDir, '.bashrc'))
      ? join(homeDir, '.bashrc')
      : join(homeDir, '.bash_profile');
    add('bash', bashRc);
  }

  // Also detect existing rc files if primary wasn't recognized
  if (results.length === 0) {
    if (existsSync(join(homeDir, '.zshrc'))) add('zsh', join(homeDir, '.zshrc'));
    if (existsSync(join(homeDir, '.bashrc'))) add('bash', join(homeDir, '.bashrc'));
    if (existsSync(join(homeDir, '.config', 'fish'))) {
      add('fish', join(homeDir, '.config', 'fish', 'conf.d', 'adaption-adapter.fish'));
    }
  }

  if (results.length === 0) {
    add('zsh', join(homeDir, '.zshrc'));
  }

  return results;
}

export function ensureShellRcSourced(
  rcPath: string,
  shellName: 'zsh' | 'bash' | 'fish',
  adapterDir: string,
  dryRun = false,
): { modified: boolean; backupPath?: string } {
  const scriptPath =
    shellName === 'fish'
      ? getFishShellScriptPath(adapterDir)
      : getPosixShellScriptPath(adapterDir);

  const sourceLine =
    shellName === 'fish'
      ? `test -r ${shellQuote(scriptPath)}; and source ${shellQuote(scriptPath)}`
      : `[ -r ${shellQuote(scriptPath)} ] && . ${shellQuote(scriptPath)}`;

  const block = `${BLOCK_START}\n${sourceLine}\n${BLOCK_END}`;

  const existing = existsSync(rcPath) ? readFileSync(rcPath, 'utf8') : '';
  const blockRegex = new RegExp(
    `${escapeRegex(BLOCK_START)}[\\s\\S]*?${escapeRegex(BLOCK_END)}`,
    'm',
  );

  let next: string;
  const hasBlock = blockRegex.test(existing);
  if (hasBlock) {
    next = existing.replace(blockRegex, block);
    if (next === existing) return { modified: false };
  } else {
    const sep = existing.length > 0 && !existing.endsWith('\n') ? '\n\n' : existing.length > 0 ? '\n' : '';
    next = `${existing}${sep}${block}\n`;
  }

  const { backupPath } = atomicWriteFile(rcPath, next, { dryRun, backup: !hasBlock && existsSync(rcPath) });
  return { modified: true, backupPath };
}

export function removeShellRcBlock(rcPath: string, dryRun = false): boolean {
  if (!existsSync(rcPath)) return false;
  const existing = readFileSync(rcPath, 'utf8');
  const blockRegex = new RegExp(
    `^${escapeRegex(BLOCK_START)}\\r?\\n[\\s\\S]*?^${escapeRegex(BLOCK_END)}(?:\\r?\\n|$)`,
    'm',
  );
  const match = blockRegex.exec(existing);
  if (!match) return false;

  let removeStart = match.index;
  const removeEnd = match.index + match[0].length;

  // Remove only the single blank-line separator added before our block by ensureShellRcSourced
  if (removeStart >= 2 && existing[removeStart - 1] === '\n' && existing[removeStart - 2] === '\n') {
    removeStart -= 1;
  } else if (
    removeStart >= 3 &&
    existing[removeStart - 2] === '\r' &&
    existing[removeStart - 1] === '\n' &&
    existing[removeStart - 3] === '\n'
  ) {
    removeStart -= 2;
  }

  const next = existing.slice(0, removeStart) + existing.slice(removeEnd);
  atomicWriteFile(rcPath, next, { dryRun, backup: false });
  return true;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
