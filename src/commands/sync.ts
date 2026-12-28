import { theme } from '../theme.js';
import * as p from '../ui.js';
import { fetchAdaptionModels, toModelInfo } from '../catalog.js';
import { findClient } from '../clients/index.js';
import { getAdapterDir, readSavedApiKey, readState } from '../state.js';
import type { ClientAdapter, ModelInfo } from '../types.js';
import { resolveHomeDir } from '../utils/fs.js';
import {
  applyClientsAndPersist,
  ClientApplyError,
  type GlobalCliOptions,
  printApplySummary,
  printBanner,
  resolveBaseUrl,
  validateAliasOptions,
} from './shared.js';

export async function runSyncCommand(opts: GlobalCliOptions & { refresh?: boolean }): Promise<void> {
  const homeDir = resolveHomeDir();
  const cwd = process.cwd();
  const adapterDir = getAdapterDir(homeDir);
  const validatedAliases = validateAliasOptions(adapterDir, opts.aliases);
  const state = readState(adapterDir);

  if (!opts.json) printBanner();

  const configuredIds = Object.keys(state.clients);
  if (configuredIds.length === 0) {
    throw new Error('No clients configured yet. Run `adapter` first.');
  }

  const apiKey = opts.apiKey?.trim() || process.env.ADAPTION_API_KEY?.trim() || readSavedApiKey(adapterDir);
  if (!apiKey) {
    throw new Error('No API key found. Pass --api-key or set ADAPTION_API_KEY.');
  }

  const baseUrl = resolveBaseUrl(opts, state);
  const includeStacks = opts.includeStacks ?? state.includeStacks;

  let freshById = new Map<string, ModelInfo>();
  if (opts.refresh && !opts.offline) {
    const spin = opts.json ? null : p.spinner();
    spin?.start(`Refreshing models from ${baseUrl}...`);
    const fetched = await fetchAdaptionModels({ apiKey, baseUrl, includeStacks });
    if (fetched.fromApi) {
      freshById = new Map(fetched.models.map((m) => [m.id, m]));
      spin?.stop(`Refreshed ${fetched.models.length} model(s).`);
    } else {
      spin?.stop(theme.warn(fetched.error || "Refresh failed; using cached metadata."));
    }
  }

  const modelIds = opts.models.length > 0 ? opts.models : state.selectedModels;
  const models = modelIds.map((id) => freshById.get(id) ?? state.modelCache[id] ?? toModelInfo({ id }));
  const defaultId = opts.defaultModel || state.defaultModel || models[0]?.id;
  if (opts.defaultModel && !models.some((m) => m.id === opts.defaultModel)) {
    const extra = freshById.get(opts.defaultModel) ?? state.modelCache[opts.defaultModel] ?? toModelInfo({ id: opts.defaultModel });
    models.unshift(extra);
  }
  const defaultModel = models.find((m) => m.id === defaultId) ?? models[0];
  if (!defaultModel) {
    throw new Error('No models selected. Run `adapter setup` first.');
  }

  const clients: ClientAdapter[] = [];
  const aliasMap: Record<string, string | undefined> = {};
  for (const id of configuredIds) {
    const client = findClient(adapterDir, id);
    if (client) {
      clients.push(client);
      if (Object.prototype.hasOwnProperty.call(validatedAliases, id)) {
        const explicit = validatedAliases[id];
        aliasMap[id] = explicit === 'none' || explicit === '' ? undefined : explicit;
      } else {
        aliasMap[id] = state.clients[id]?.aliasName;
      }
    }
  }

  const { results, failures, shellRcModified } = await applyClientsAndPersist({
    homeDir,
    cwd,
    adapterDir,
    state,
    apiKey,
    baseUrl,
    includeStacks,
    models,
    defaultModel,
    clients,
    aliasMap,
    claudeTiers: state.clients.claude?.claudeTiers,
    opts: { ...opts, aliases: validatedAliases, yes: true },
  });

  printApplySummary(results, shellRcModified, opts, failures);
  if (failures.length > 0) {
    throw new ClientApplyError(failures, opts.json);
  }
  if (!opts.json) {
    p.outro(
      opts.dryRun
        ? theme.warn('Dry run complete — nothing was written.')
        : theme.sage(`Synced ${results.length} client(s).`),
    );
  }
}
