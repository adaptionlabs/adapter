import { readCustomClients } from '../state.js';
import type { ClientAdapter } from '../types.js';
import { aiderAdapter } from './aider.js';
import { claudeAdapter } from './claude.js';
import { clineAdapter } from './cline.js';
import { codexAdapter } from './codex.js';
import { continueAdapter } from './continue.js';
import { cursorAdapter } from './cursor.js';
import { createCustomClientAdapter } from './custom.js';
import { gooseAdapter } from './goose.js';
import { hermesAdapter } from './hermes.js';
import { kiloAdapter } from './kilo.js';
import { openclawAdapter } from './openclaw.js';
import { opencodeAdapter } from './opencode.js';
import { piRoamAdapter } from './pi-roam.js';
import { piAdapter } from './pi.js';
import { t3codeAdapter } from './t3code.js';
import { zedAdapter } from './zed.js';

export const BUILTIN_CLIENTS: readonly ClientAdapter[] = [
  claudeAdapter,
  piAdapter,
  piRoamAdapter,
  opencodeAdapter,
  codexAdapter,
  cursorAdapter,
  t3codeAdapter,
  clineAdapter,
  kiloAdapter,
  openclawAdapter,
  hermesAdapter,
  aiderAdapter,
  continueAdapter,
  gooseAdapter,
  zedAdapter,
];

export function getAllClients(adapterDir: string): ClientAdapter[] {
  const customDefs = readCustomClients(adapterDir);
  const byId = new Map<string, ClientAdapter>();
  for (const client of BUILTIN_CLIENTS) {
    byId.set(client.id, client);
  }
  for (const def of customDefs) {
    byId.set(def.id, createCustomClientAdapter(def));
  }
  return Array.from(byId.values());
}

const CLIENT_ID_ALIASES: Readonly<Record<string, string>> = {
  'grok-build': 'cursor',
  grokbuild: 'cursor',
  grok: 'cursor',
  t3: 't3code',
  't3-code': 't3code',
  roam: 'pi-roam',
  piroam: 'pi-roam',
  pi_roam: 'pi-roam',
};

export function normalizeClientId(id: string): string {
  const lower = id.trim().toLowerCase();
  return CLIENT_ID_ALIASES[lower] ?? lower;
}

export function findClient(adapterDir: string, id: string): ClientAdapter | undefined {
  const canonical = normalizeClientId(id);
  return getAllClients(adapterDir).find((c) => c.id === canonical);
}
