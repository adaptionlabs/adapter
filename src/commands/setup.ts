import { theme } from '../theme.js';
import * as p from '../ui.js';
import { getAdapterDir, readState } from '../state.js';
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
  selectClients,
  selectModels,
  validateAliasOptions,
} from './shared.js';

export async function runSetupCommand(opts: GlobalCliOptions): Promise<void> {
  const homeDir = resolveHomeDir();
  const cwd = process.cwd();
  const adapterDir = getAdapterDir(homeDir);
  const validatedOpts: GlobalCliOptions = {
    ...opts,
    aliases: validateAliasOptions(adapterDir, opts.aliases),
  };
  const state = readState(adapterDir);

  if (!validatedOpts.json) {
    printBanner();
  }

  const { apiKey, baseUrl, availableModels, includeStacks } = await resolveApiKeyAndModels(
    adapterDir,
    state,
    validatedOpts,
  );

  const { selected, defaultModel } = await selectModels(availableModels, state, validatedOpts);
  const clients = await selectClients(adapterDir, homeDir, state, validatedOpts);

  const aliasMap: Record<string, string | undefined> = {};
  let claudeTiers: ClaudeTierModels | undefined;

  for (const client of clients) {
    if (client.id === 'claude') {
      claudeTiers = await promptClaudeTiers(
        selected,
        defaultModel,
        state.clients.claude?.claudeTiers,
        validatedOpts,
      );
    }
    if (client.supportsAlias) {
      aliasMap[client.id] = await promptClientAlias(
        client,
        state.clients[client.id]?.aliasName,
        validatedOpts,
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
    opts: validatedOpts,
  });

  printApplySummary(results, shellRcModified, validatedOpts, failures);
  if (failures.length > 0) {
    throw new ClientApplyError(failures, validatedOpts.json);
  }

  if (!validatedOpts.json) {
    p.outro(
      validatedOpts.dryRun
        ? theme.warn('Dry run complete — nothing was written.')
        : `${theme.sage('All set.')} Add more clients anytime with ${theme.sky('adapter add')} or define new ones with ${theme.sky('adapter client add')}.`,
    );
  }
}
