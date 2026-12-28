import { theme } from '../theme.js';
import * as p from '../ui.js';
import { getAllClients } from '../clients/index.js';
import {
  getAdapterDir,
  getApiKeyPath,
  readCustomClients,
  readSavedApiKey,
  readState,
} from '../state.js';
import { maskApiKey, resolveHomeDir } from '../utils/fs.js';
import { type GlobalCliOptions, printBanner } from './shared.js';

export async function runStatusCommand(opts: GlobalCliOptions): Promise<void> {
  const homeDir = resolveHomeDir();
  const adapterDir = getAdapterDir(homeDir);
  const state = readState(adapterDir);
  const savedKey = readSavedApiKey(adapterDir);
  const envKey = process.env.ADAPTION_API_KEY?.trim();
  const customClients = readCustomClients(adapterDir);
  const allClients = getAllClients(adapterDir);

  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          adapterDir,
          baseUrl: state.baseUrl,
          apiKeyConfigured: Boolean(savedKey || envKey),
          apiKeySource: envKey ? "env" : savedKey ? "file" : null,
          defaultModel: state.defaultModel || null,
          selectedModels: state.selectedModels,
          configuredClients: state.clients,
          customClients: customClients.map((c) => ({ id: c.id, name: c.name, type: c.type })),
          shellRcFiles: state.shellRcFiles,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  printBanner();

  const keyStatus = envKey
    ? `${theme.sage("set via $ADAPTION_API_KEY")} ${theme.muted(`(${maskApiKey(envKey)})`)}`
    : savedKey
      ? `${theme.sage("saved")} ${theme.muted(`(${maskApiKey(savedKey)}) in ${getApiKeyPath(adapterDir)}`)}`
      : theme.error("not configured");

  const headerLines = [
    `${theme.muted("API key")}   ${keyStatus}`,
    `${theme.muted("Base URL")}  ${state.baseUrl}`,
    `${theme.muted("Default")}   ${state.defaultModel ? theme.sky(state.defaultModel) : theme.muted("(none)")}`,
    `${theme.muted("Models")}    ${
      state.selectedModels.length === 0
        ? theme.muted('(none)')
        : state.selectedModels.length <= 5
          ? state.selectedModels.join(', ')
          : `${state.selectedModels.slice(0, 5).join(', ')} ${theme.muted(`(+${state.selectedModels.length - 5} more)`)}`
    }`,
  ];
  p.note(headerLines.join("\n"), "Adaption Inference");

  const configuredEntries = Object.values(state.clients);
  if (configuredEntries.length === 0) {
    p.log.info('No clients configured yet. Run `adapter` to set up your coding agents.');
  } else {
    const clientLines: string[] = [];
    for (const c of configuredEntries) {
      const meta = allClients.find((x) => x.id === c.id);
      const label = meta ? `${meta.name} (${c.id})` : c.id;
      const aliasPart = c.aliasName ? ` ${theme.muted("·")} alias ${theme.sky(c.aliasName)}` : "";
      clientLines.push(`${theme.sage("✓")} ${label}${aliasPart}`);
      for (const f of c.files) {
        clientLines.push(`    ${theme.muted(f)}`);
      }
    }
    p.note(clientLines.join("\n"), "Configured clients");
  }

  if (customClients.length > 0) {
    p.log.info(`Custom clients defined: ${theme.blush(customClients.map((c) => c.id).join(", "))}`);
  }
  p.outro(`State directory: ${theme.muted(adapterDir)}`);
}
