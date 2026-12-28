import { theme } from '../theme.js';
import * as p from '../ui.js';
import { findClient, getAllClients, normalizeClientId } from '../clients/index.js';
import { removeShellRcBlock, writeShellIntegrationFiles } from '../shell.js';
import { deleteSavedApiKey, getAdapterDir, readState, writeState } from '../state.js';
import type { RemoveResult } from '../types.js';
import { resolveHomeDir } from '../utils/fs.js';
import { type ApplyFailure, assertNotCancelled, ClientApplyError, type GlobalCliOptions, printBanner } from './shared.js';

export async function runRemoveCommand(
  positionalClients: string[],
  opts: GlobalCliOptions & { all?: boolean; removeKey?: boolean },
): Promise<void> {
  const homeDir = resolveHomeDir();
  const cwd = process.cwd();
  const adapterDir = getAdapterDir(homeDir);
  const state = readState(adapterDir);

  if (!opts.json) printBanner();

  const configuredIds = Object.keys(state.clients);
  let targetIds: string[];

  if (opts.all) {
    targetIds = configuredIds;
  } else if (positionalClients.length > 0 || opts.clients.length > 0) {
    const allClients = getAllClients(adapterDir);
    const knownIds = new Set(allClients.map((c) => c.id));
    const normalizedIds: string[] = [];
    for (const rawId of [...opts.clients, ...positionalClients]) {
      const id = normalizeClientId(rawId);
      if (!knownIds.has(id) && !Object.prototype.hasOwnProperty.call(state.clients, id)) {
        const available = allClients.map((c) => c.id).join(', ');
        throw new Error(`Unknown client "${rawId}". Available: ${available}`);
      }
      if (!normalizedIds.includes(id)) {
        normalizedIds.push(id);
      }
    }
    targetIds = normalizedIds;
  } else if (configuredIds.length === 0) {
    if (!opts.json) p.outro('No configured clients to remove.');
    return;
  } else if (opts.yes) {
    targetIds = configuredIds;
  } else {
    targetIds = assertNotCancelled(
      await p.multiselect({
        message: 'Select clients to disconnect from Adaption Inference:',
        options: configuredIds.map((id) => ({
          value: id,
          label: id,
          hint: state.clients[id]?.aliasName ? `alias: ${state.clients[id].aliasName}` : undefined,
        })),
        required: true,
      }),
    );
  }

  const results: RemoveResult[] = [];
  const failures: ApplyFailure[] = [];
  for (const id of targetIds) {
    const adapter = findClient(adapterDir, id);
    if (adapter) {
      try {
        const res = await adapter.remove({
          homeDir,
          cwd,
          adapterDir,
          dryRun: opts.dryRun,
          baseUrl: state.baseUrl,
          previousState: state.clients[id],
        });
        results.push(res);
      } catch (err) {
        // Keep the client in state so the user can fix the file and retry.
        failures.push({ clientId: id, error: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }
    delete state.clients[id];
  }

  const remaining = Object.keys(state.clients).length;
  const cleanedRc: string[] = [];
  if (remaining === 0 && opts.all) {
    for (const rc of state.shellRcFiles) {
      if (removeShellRcBlock(rc, opts.dryRun)) cleanedRc.push(rc);
    }
    state.shellRcFiles = [];
    if (opts.removeKey) {
      deleteSavedApiKey(adapterDir, opts.dryRun);
    }
  }

  writeShellIntegrationFiles(adapterDir, state, opts.dryRun);
  writeState(adapterDir, state, opts.dryRun);

  if (opts.json) {
    process.stdout.write(JSON.stringify({ dryRun: opts.dryRun, results, ...(failures.length > 0 ? { failures } : {}), cleanedRc }, null, 2) + "\n");
    if (failures.length > 0) throw new ClientApplyError(failures, true, 'remove');
    return;
  }

  for (const r of results) {
    p.log.success(`Removed ${theme.sky(r.clientId)}`);
    for (const n of r.notes) p.log.info(`  ${n}`);
  }
  if (cleanedRc.length > 0) {
    p.log.success(`Removed shell integration from: ${cleanedRc.join(", ")}`);
  }
  if (failures.length > 0) throw new ClientApplyError(failures, false, 'remove');
  p.outro(opts.dryRun ? theme.warn('Dry run complete.') : theme.sage('Done.'));
}
