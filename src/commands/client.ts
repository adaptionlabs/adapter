import { theme } from '../theme.js';
import * as p from '../ui.js';
import { BUILTIN_CLIENTS, getAllClients } from '../clients/index.js';
import {
  getAdapterDir,
  getCustomClientsPath,
  readCustomClients,
  readState,
  writeCustomClients,
} from '../state.js';
import type { CustomClientDefinition } from '../types.js';
import { resolveHomeDir } from '../utils/fs.js';
import { runAddCommand } from './add.js';
import {
  assertNotCancelled,
  type GlobalCliOptions,
  printBanner,
  validateAliasName,
} from './shared.js';

export async function runClientCommand(
  subcommand: string | undefined,
  positionals: string[],
  opts: GlobalCliOptions,
): Promise<void> {
  const homeDir = resolveHomeDir();
  const adapterDir = getAdapterDir(homeDir);

  if (!subcommand || subcommand === 'list' || subcommand === 'ls') {
    const all = getAllClients(adapterDir);
    if (opts.json) {
      process.stdout.write(
        JSON.stringify(
          all.map((c) => ({
            id: c.id,
            name: c.name,
            mechanism: c.mechanism,
            supportsAlias: c.supportsAlias,
            isCustom: Boolean(c.isCustom),
            detected: c.detect(homeDir).installed,
          })),
          null,
          2,
        ) + "\n",
      );
      return;
    }
    printBanner();
    const lines = all.map((c) => {
      const det = c.detect(homeDir).installed ? theme.sage("detected") : theme.muted("not detected");
      const kind = c.isCustom
        ? theme.blush("custom".padEnd(13))
        : theme.muted(c.mechanism.padEnd(13));
      return `${theme.sky(c.id.padEnd(12))} ${c.name.padEnd(21)} ${kind} ${det}`;
    });
    p.note(lines.join("\n"), "Available clients");
    p.outro(`Custom clients file: ${theme.muted(getCustomClientsPath(adapterDir))}`);
    return;
  }

  if (subcommand === 'remove' || subcommand === 'rm') {
    const custom = readCustomClients(adapterDir);
    const id = positionals[0];
    if (!id) throw new Error("Specify a custom client ID to remove: `adapter client remove <id>`.");
    const next = custom.filter((c) => c.id !== id);
    if (next.length === custom.length) {
      throw new Error(`No custom client named "${id}" found in ${getCustomClientsPath(adapterDir)}.`);
    }
    const state = readState(adapterDir);
    if (Object.prototype.hasOwnProperty.call(state.clients, id)) {
      throw new Error(
        `Custom client "${id}" is still configured. Run \`adapter remove ${id}\` first before removing its definition.`,
      );
    }
    writeCustomClients(adapterDir, next, opts.dryRun);
    if (opts.json) {
      process.stdout.write(JSON.stringify({ removed: id }, null, 2) + "\n");
    } else {
      p.log.success(`Removed custom client "${id}".`);
    }
    return;
  }

  if (subcommand !== 'add') {
    throw new Error(`Unknown subcommand "client ${subcommand}". Use: list, add, remove.`);
  }

  if (!opts.json) printBanner();

  const id = assertNotCancelled(
    await p.text({
      message: 'Custom client ID (lowercase slug, e.g. "my-agent"):',
      initialValue: positionals[0] || "",
      validate(v) {
        const s = v.trim();
        if (!s) return "ID is required.";
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(s)) return "Use lowercase letters, digits, - or _.";
        if (BUILTIN_CLIENTS.some((b) => b.id === s)) return `"${s}" is a built-in client ID.`;
        return undefined;
      },
    }),
  ).trim();

  const name = assertNotCancelled(
    await p.text({
      message: 'Display name:',
      placeholder: id,
      initialValue: id,
    }),
  ).trim();

  const kind = assertNotCancelled(
    await p.select({
      message: 'How should Adaption Inference be configured for this client?',
      options: [
        {
          value: 'env-wrapper',
          label: 'Environment wrapper + alias',
          hint: 'launches binary with custom env vars (like Claude Code / Aider)',
        },
        {
          value: 'json-config',
          label: 'JSON / JSONC config file write',
          hint: 'merges a provider block into a JSON config file (like Pi / OpenCode)',
        },
      ],
    }),
  );

  let def: CustomClientDefinition;

  if (kind === 'env-wrapper') {
    const binary = assertNotCancelled(
      await p.text({
        message: 'Executable binary name (on PATH):',
        placeholder: id,
        initialValue: id,
        validate: (v) => (v.trim() ? undefined : "Binary name is required."),
      }),
    ).trim();

    const defaultAlias = assertNotCancelled(
      await p.text({
        message: 'Default side-by-side command / alias name:',
        initialValue: `${id}-adaption`,
        validate: validateAliasName,
      }),
    ).trim();

    const apiKeyEnv = assertNotCancelled(
      await p.text({
        message: 'Environment variable name for the API key:',
        initialValue: 'OPENAI_API_KEY',
        validate: (v) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.trim()) ? undefined : "Invalid env var name."),
      }),
    ).trim();

    const baseUrlEnv = assertNotCancelled(
      await p.text({
        message: 'Environment variable name for the Base URL (blank to skip):',
        initialValue: 'OPENAI_BASE_URL',
      }),
    ).trim();

    const modelEnv = assertNotCancelled(
      await p.text({
        message: 'Environment variable name for the default model (blank to skip):',
        initialValue: '',
      }),
    ).trim();

    const env: Record<string, string> = {
      [apiKeyEnv]: '{{apiKey}}',
    };
    if (baseUrlEnv) env[baseUrlEnv] = '{{baseUrl}}';
    if (modelEnv) env[modelEnv] = '{{defaultModel}}';

    def = {
      id,
      name,
      type: 'env-wrapper',
      binary,
      defaultAlias,
      env,
    };
  } else {
    const configPath = assertNotCancelled(
      await p.text({
        message: 'Config file path (supports ~/...):',
        placeholder: `~/.config/${id}/config.json`,
        validate: (v) => (v.trim() ? undefined : "Config path is required."),
      }),
    ).trim();

    const mergeKey = assertNotCancelled(
      await p.text({
        message: 'Dot-path key to merge into (e.g. providers.adaption):',
        initialValue: 'providers.adaption',
        validate: (v) => (v.trim() ? undefined : "Merge key is required."),
      }),
    ).trim();

    def = {
      id,
      name,
      type: 'json-config',
      configPath,
      mergeKey,
      template: {
        name: 'Adaption',
        baseUrl: '{{baseUrl}}',
        apiKey: '$ADAPTION_API_KEY',
        defaultModel: '{{defaultModel}}',
        models: '{{modelsArray}}',
      },
    };
  }

  const existing = readCustomClients(adapterDir).filter((c) => c.id !== def.id);
  existing.push(def);
  const savedPath = writeCustomClients(adapterDir, existing, opts.dryRun);

  p.log.success(`Saved custom client "${def.id}" to ${savedPath}`);

  const configureNow = assertNotCancelled(
    await p.confirm({
      message: `Configure ${def.name} with Adaption Inference now?`,
      initialValue: true,
    }),
  );

  if (configureNow) {
    await runAddCommand([def.id], opts);
  } else {
    p.outro(`Run ${theme.sky(`adapter add ${def.id}`)} whenever you are ready to connect it.`);
  }
}
