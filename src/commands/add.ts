import { theme } from '../theme.js';
import * as p from '../ui.js';
import { toModelInfo } from '../catalog.js';
import { getAdapterDir, readSavedApiKey, readState } from '../state.js';
import type { ClaudeTierModels } from '../types.js';
import { resolveHomeDir } from '../utils/fs.js';
import {
  applyClientsAndPersist,
  ClientApplyError,
  type GlobalCliOptions,
  printApplySummary,
  printBanner,
  promptClaudeTiers,
  promptClientAlias,
  resolveApiKeyAndModels,
  resolveBaseUrl,
  selectClients,
  selectModels,
  validateAliasOptions,
} from './shared.js';

export async function runAddCommand(positionalClients: string[], opts: GlobalCliOptions): Promise<void> {
  const homeDir = resolveHomeDir();
  const cwd = process.cwd();
  const adapterDir = getAdapterDir(homeDir);
  const state = readState(adapterDir);

  const mergedOpts: GlobalCliOptions = {
    ...opts,
    clients: [...opts.clients, ...positionalClients],
    aliases: validateAliasOptions(adapterDir, opts.aliases),
  };

  if (!opts.json) printBanner();

  const savedKey = mergedOpts.apiKey || process.env.ADAPTION_API_KEY?.trim() || readSavedApiKey(adapterDir);
  let apiKey = savedKey;
  let baseUrl = resolveBaseUrl(mergedOpts, state);
  let includeStacks = mergedOpts.includeStacks ?? state.includeStacks;
  let selected = state.selectedModels.map((id) => state.modelCache[id] ?? toModelInfo({ id }));
  let defaultModel = selected.find((m) => m.id === state.defaultModel) ?? selected[0];

  if (!apiKey || selected.length === 0 || mergedOpts.models.length > 0) {
    const resolved = await resolveApiKeyAndModels(adapterDir, state, mergedOpts);
    apiKey = resolved.apiKey;
    baseUrl = resolved.baseUrl;
    includeStacks = resolved.includeStacks;
    const modelChoice = await selectModels(resolved.availableModels, state, mergedOpts);
    selected = modelChoice.selected;
    defaultModel = modelChoice.defaultModel;
  } else {
    if (mergedOpts.defaultModel) {
      const existing = selected.find((m) => m.id === mergedOpts.defaultModel);
      if (existing) {
        defaultModel = existing;
      } else {
        const extra = state.modelCache[mergedOpts.defaultModel] ?? toModelInfo({ id: mergedOpts.defaultModel });
        selected.unshift(extra);
        defaultModel = extra;
      }
    }
    if (!opts.json) {
      p.log.info(
        `Using saved models (${selected.length} selected, default: ${theme.sky(defaultModel.id)}). Pass --models to change.`,
      );
    }
  }

  const clients = await selectClients(
    adapterDir,
    homeDir,
    state,
    mergedOpts,
    'Select additional coding agents / harnesses to connect:',
  );

  const aliasMap: Record<string, string | undefined> = {};
  let claudeTiers: ClaudeTierModels | undefined;

  for (const client of clients) {
    if (client.id === 'claude') {
      claudeTiers = await promptClaudeTiers(
        selected,
        defaultModel,
        state.clients.claude?.claudeTiers,
        mergedOpts,
      );
    }
    if (client.supportsAlias) {
      aliasMap[client.id] = await promptClientAlias(
        client,
        state.clients[client.id]?.aliasName,
        mergedOpts,
      );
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
    models: selected,
    defaultModel,
    clients,
    aliasMap,
    claudeTiers,
    opts: mergedOpts,
  });

  printApplySummary(results, shellRcModified, mergedOpts, failures);
  if (failures.length > 0) {
    throw new ClientApplyError(failures, mergedOpts.json);
  }
  if (!opts.json) {
    p.outro(
      mergedOpts.dryRun
        ? theme.warn('Dry run complete — nothing was written.')
        : theme.sage('Connected client(s) to Adaption Inference.'),
    );
  }
}
