import { theme } from '../theme.js';
import * as p from '../ui.js';
import { findClient, normalizeClientId } from '../clients/index.js';
import { writeShellIntegrationFiles } from '../shell.js';
import { getAdapterDir, readState, writeState } from '../state.js';
import { resolveHomeDir } from '../utils/fs.js';
import {
  assertNotCancelled,
  type GlobalCliOptions,
  printBanner,
  promptClientAlias,
  validateAliasName,
  validateAliasOptions,
} from './shared.js';

export async function runAliasCommand(
  positionals: string[],
  opts: GlobalCliOptions & { none?: boolean },
): Promise<void> {
  const homeDir = resolveHomeDir();
  const adapterDir = getAdapterDir(homeDir);
  const validatedOpts = {
    ...opts,
    aliases: validateAliasOptions(adapterDir, opts.aliases),
  };
  const state = readState(adapterDir);

  const wrapperClients = Object.values(state.clients).filter((c) => Boolean(c.wrapperPath));

  if (positionals.length === 0 && validatedOpts.json) {
    const map: Record<string, { alias?: string; wrapperPath?: string }> = {};
    for (const c of wrapperClients) {
      map[c.id] = { alias: c.aliasName, wrapperPath: c.wrapperPath };
    }
    process.stdout.write(JSON.stringify(map, null, 2) + "\n");
    return;
  }

  if (!validatedOpts.json) printBanner();

  if (wrapperClients.length === 0) {
    p.log.warn('No wrapper-based clients are configured yet (e.g. Claude Code, Codex, Aider, Goose). Run `adapter` first.');
    return;
  }

  let clientId = positionals[0] ? normalizeClientId(positionals[0]) : undefined;
  if (!clientId) {
    clientId = assertNotCancelled(
      await p.select({
        message: 'Select a client to configure its shell alias:',
        options: wrapperClients.map((c) => ({
          value: c.id,
          label: c.id,
          hint: c.aliasName ? `current alias: ${c.aliasName}` : "no alias set",
        })),
      }),
    );
  }

  const entry = state.clients[clientId];
  if (!entry || !entry.wrapperPath) {
    throw new Error(`Client "${clientId}" is not configured with a wrapper script.`);
  }

  let nextAlias: string | undefined;
  if (validatedOpts.none || positionals[1] === "none") {
    nextAlias = undefined;
  } else if (positionals[1]) {
    const err = validateAliasName(positionals[1]);
    if (err) throw new Error(err);
    nextAlias = positionals[1].trim();
  } else {
    const adapter = findClient(adapterDir, clientId);
    if (!adapter) throw new Error(`Unknown client "${clientId}".`);
    nextAlias = await promptClientAlias(adapter, entry.aliasName, validatedOpts);
  }

  entry.aliasName = nextAlias;
  writeShellIntegrationFiles(adapterDir, state, validatedOpts.dryRun);
  writeState(adapterDir, state, validatedOpts.dryRun);

  if (validatedOpts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          dryRun: validatedOpts.dryRun,
          clientId,
          aliasName: nextAlias ?? null,
          wrapperPath: entry.wrapperPath,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  if (validatedOpts.dryRun) {
    if (nextAlias) {
      p.log.info(`Would alias ${theme.sky(nextAlias)} ${theme.muted("→")} ${entry.wrapperPath}`);
    } else {
      p.log.info(`Would remove shell alias for ${clientId}. Wrapper remains at ${entry.wrapperPath}.`);
    }
    p.outro(theme.warn('Dry run complete — nothing was written.'));
    return;
  }

  if (nextAlias) {
    p.log.success(`Aliased ${theme.sky(nextAlias)} ${theme.muted("→")} ${entry.wrapperPath}`);
    if (nextAlias === entry.targetBinary) {
      p.log.info(`Tip: run \`command ${entry.targetBinary}\` whenever you want the original binary.`);
    }
  } else {
    p.log.success(`Removed shell alias for ${clientId}. Wrapper remains at ${entry.wrapperPath}.`);
  }
  p.outro('Reload your shell (e.g. `exec $SHELL`) for alias changes to take effect.');
}
