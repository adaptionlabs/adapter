import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BASE_URL } from './catalog.js';
import type { AdapterState, CustomClientDefinition, CustomClientsFile } from './types.js';
import { atomicWriteFile, ensureDir } from './utils/fs.js';

export function getAdapterDir(homeDir: string): string {
  if (process.env.ADAPTION_ADAPTER_HOME) {
    return process.env.ADAPTION_ADAPTER_HOME;
  }
  return join(homeDir, '.config', 'adaption-adapter');
}

export function getApiKeyPath(adapterDir: string): string {
  return join(adapterDir, 'api-key');
}

export function getStatePath(adapterDir: string): string {
  return join(adapterDir, 'state.json');
}

export function getCustomClientsPath(adapterDir: string): string {
  return join(adapterDir, 'clients.json');
}

export function getBinDir(adapterDir: string): string {
  return join(adapterDir, 'bin');
}

export function defaultState(): AdapterState {
  return {
    version: 1,
    baseUrl: DEFAULT_BASE_URL,
    includeStacks: false,
    selectedModels: [],
    defaultModel: '',
    modelCache: {},
    clients: {},
    shellRcFiles: [],
    exportApiKeyInShell: true,
  };
}

export function readState(adapterDir: string): AdapterState {
  const path = getStatePath(adapterDir);
  if (!existsSync(path)) return defaultState();
  const content = readFileSync(path, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not parse state file ${path}: ${detail}`, { cause: err });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid state file ${path}: expected a JSON object`);
  }
  const parsed = raw as Partial<AdapterState>;
  if (
    parsed.modelCache !== undefined &&
    (!parsed.modelCache || typeof parsed.modelCache !== 'object' || Array.isArray(parsed.modelCache))
  ) {
    throw new Error(`Invalid state file ${path}: expected "modelCache" to be an object`);
  }
  if (
    parsed.clients !== undefined &&
    (!parsed.clients || typeof parsed.clients !== 'object' || Array.isArray(parsed.clients))
  ) {
    throw new Error(`Invalid state file ${path}: expected "clients" to be an object`);
  }
  if (parsed.shellRcFiles !== undefined && !Array.isArray(parsed.shellRcFiles)) {
    throw new Error(`Invalid state file ${path}: expected "shellRcFiles" to be an array`);
  }
  if (parsed.selectedModels !== undefined && !Array.isArray(parsed.selectedModels)) {
    throw new Error(`Invalid state file ${path}: expected "selectedModels" to be an array`);
  }
  return {
    ...defaultState(),
    ...parsed,
    modelCache: parsed.modelCache ?? {},
    clients: parsed.clients ?? {},
    shellRcFiles: parsed.shellRcFiles ?? [],
  };
}

export function writeState(adapterDir: string, state: AdapterState, dryRun = false): void {
  if (dryRun) return;
  ensureDir(adapterDir, 0o700);
  atomicWriteFile(getStatePath(adapterDir), JSON.stringify(state, null, 2) + '\n', {
    mode: 0o600,
    backup: false,
  });
}

export function readSavedApiKey(adapterDir: string): string | undefined {
  const path = getApiKeyPath(adapterDir);
  if (!existsSync(path)) return undefined;
  const key = readFileSync(path, 'utf8').trim();
  return key || undefined;
}

export function saveApiKey(adapterDir: string, apiKey: string, dryRun = false): string {
  const path = getApiKeyPath(adapterDir);
  if (dryRun) return path;
  ensureDir(adapterDir, 0o700);
  atomicWriteFile(path, apiKey.trim() + '\n', { mode: 0o600, backup: false });
  return path;
}

export function deleteSavedApiKey(adapterDir: string, dryRun = false): void {
  const path = getApiKeyPath(adapterDir);
  if (!dryRun && existsSync(path)) {
    rmSync(path, { force: true });
  }
}

export function readCustomClients(adapterDir: string): CustomClientDefinition[] {
  const path = getCustomClientsPath(adapterDir);
  if (!existsSync(path)) return [];
  const content = readFileSync(path, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not parse custom clients file ${path}: ${detail}`, { cause: err });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid custom clients file ${path}: expected a JSON object`);
  }
  const parsed = raw as Partial<CustomClientsFile>;
  if (!Array.isArray(parsed.clients)) {
    throw new Error(`Invalid custom clients file ${path}: expected "clients" to be an array`);
  }
  return parsed.clients;
}

export function writeCustomClients(
  adapterDir: string,
  clients: CustomClientDefinition[],
  dryRun = false,
): string {
  const path = getCustomClientsPath(adapterDir);
  if (dryRun) return path;
  ensureDir(adapterDir, 0o700);
  const doc: CustomClientsFile = { version: 1, clients };
  atomicWriteFile(path, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, backup: false });
  return path;
}
