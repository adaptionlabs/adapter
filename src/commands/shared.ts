import { theme } from '../theme.js';
import * as p from '../ui.js';
import {
  DEFAULT_BASE_URL,
  fallbackModels,
  fetchAdaptionModels,
  normalizeBaseUrl,
  pickFastModelId,
  toModelInfo,
} from '../catalog.js';
import { getAllClients, normalizeClientId } from '../clients/index.js';
import {
  detectUserShells,
  ensureShellRcSourced,
  writeShellIntegrationFiles,
} from '../shell.js';
import { readSavedApiKey, saveApiKey, writeState } from '../state.js';
import type {
  AdapterState,
  ApplyResult,
  ClaudeTierModels,
  ClientAdapter,
  ModelInfo,
} from '../types.js';
import { buildCreateApiKeyUrl, openUrlInBrowser } from '../utils/browser.js';
import { maskApiKey } from '../utils/fs.js';
import pkg from '../../package.json' with { type: 'json' };

export interface GlobalCliOptions {
  apiKey?: string;
  baseUrl?: string;
  clients: string[];
  models: string[];
  defaultModel?: string;
  aliases: Record<string, string>;
  includeStacks?: boolean;
  offline: boolean;
  yes: boolean;
  dryRun: boolean;
  json: boolean;
  noShell: boolean;
  scope?: 'global' | 'project';
}

export const CLI_VERSION: string = pkg.version;

export function printBanner(): void {
  p.intro(CLI_VERSION, 'Connect coding agents to Adaption Inference.');
}

export function assertNotCancelled<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel('Setup cancelled.');
    process.exit(0);
  }
  return value;
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M ctx`;
  return `${Math.round(tokens / 1000)}k ctx`;
}

export function formatModelHint(m: ModelInfo): string {
  const parts: string[] = [formatContextWindow(m.contextWindow)];
  if (m.isStack) parts.push('stack');
  if (m.vision) parts.push('vision');
  if (m.reasoning) parts.push('reasoning');
  return parts.join(' · ');
}

export interface ApplyFailure {
  clientId: string;
  error: string;
}

export class ClientApplyError extends Error {
  readonly failures: ApplyFailure[];
  readonly reported: boolean;

  constructor(failures: ApplyFailure[], reported = false, action: 'configure' | 'remove' = 'configure') {
    const detail = failures.map((f) => `${f.clientId}: ${f.error}`).join('; ');
    super(`Failed to ${action} ${failures.length} client(s): ${detail}`);
    this.name = 'ClientApplyError';
    this.failures = failures;
    this.reported = reported;
  }
}

export function validateAliasName(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return 'Alias name cannot be empty.';
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(trimmed)) {
    return 'Use letters, digits, ., _, or - (must start with a letter).';
  }
  return undefined;
}

export function validateAliasOptions(
  adapterDir: string,
  aliases: Record<string, string>,
): Record<string, string> {
  const entries = Object.entries(aliases);
  if (entries.length === 0) return {};

  const all = getAllClients(adapterDir);
  const byId = new Map(all.map((c) => [c.id, c]));
  const normalized: Record<string, string> = {};

  for (const [rawClientId, rawAlias] of entries) {
    const trimmedClient = rawClientId.trim();
    if (!trimmedClient) {
      throw new Error(`Invalid --alias "${rawClientId}=${rawAlias}". Client ID cannot be empty.`);
    }
    const id = normalizeClientId(trimmedClient);
    if (!byId.has(id)) {
      const known = all.map((c) => c.id).join(', ');
      throw new Error(`Unknown client "${rawClientId}" in --alias. Available: ${known}`);
    }
    const aliasName = rawAlias.trim();
    if (aliasName !== '' && aliasName !== 'none') {
      const err = validateAliasName(aliasName);
      if (err) {
        throw new Error(`Invalid alias "${rawAlias}" for client "${id}": ${err}`);
      }
    }
    normalized[id] = aliasName;
  }

  return normalized;
}

export function resolveBaseUrl(opts: GlobalCliOptions, state: AdapterState): string {
  return normalizeBaseUrl(
    opts.baseUrl || process.env.ADAPTION_API_BASE || state.baseUrl || DEFAULT_BASE_URL,
  );
}

export async function resolveApiKeyAndModels(
  adapterDir: string,
  state: AdapterState,
  opts: GlobalCliOptions,
): Promise<{ apiKey: string; baseUrl: string; availableModels: ModelInfo[]; includeStacks: boolean }> {
  const baseUrl = resolveBaseUrl(opts, state);
  const includeStacks = opts.includeStacks ?? state.includeStacks ?? false;

  const envKey = process.env.ADAPTION_API_KEY?.trim();
  const savedKey = readSavedApiKey(adapterDir);
  let apiKey = opts.apiKey?.trim();

  if (!apiKey) {
    const detected = envKey || savedKey;
    const sourceLabel = envKey ? "$ADAPTION_API_KEY" : "saved key";
    if (detected && opts.yes) {
      apiKey = detected;
    } else if (detected) {
      const reuse = assertNotCancelled(
        await p.confirm({
          message: `Use ${sourceLabel} (${maskApiKey(detected)})?`,
          initialValue: true,
        }),
      );
      if (reuse) apiKey = detected;
    }
  }

  const createApiKeyUrl = buildCreateApiKeyUrl();

  if (!apiKey) {
    if (opts.yes) {
      throw new Error(
        `No API key provided. Pass --api-key, set ADAPTION_API_KEY, or create one at ${createApiKeyUrl}`,
      );
    }

    const appHost = new URL(createApiKeyUrl).host;
    const keyMethod = assertNotCancelled(
      await p.select<'browser' | 'manual'>({
        message: 'How would you like to provide your Adaption API key?',
        options: [
          {
            value: 'browser',
            label: 'Create an API key in browser',
            hint: `opens ${appHost} to sign in & generate a key`,
          },
          {
            value: 'manual',
            label: 'Enter an existing API key',
            hint: 'paste a pt_live_... key',
          },
        ],
        initialValue: 'browser',
      }),
    );

    if (keyMethod === 'browser') {
      const opened = openUrlInBrowser(createApiKeyUrl);
      if (opened) {
        p.log.info(`Opened ${theme.sky(createApiKeyUrl)} in your browser.`);
        p.log.info('Sign in if prompted, create and copy an API key, then paste it below.');
      } else {
        p.log.info(`Open this link to sign in and create an API key:\n   ${theme.sky(createApiKeyUrl)}`);
      }
    }

    apiKey = assertNotCancelled(
      await p.password({
        message:
          keyMethod === 'browser'
            ? 'Paste your new Adaption API key (pt_live_...):'
            : 'Enter your Adaption API key (pt_live_...):',
        validate(v) {
          if (!v || !v.trim()) return `API key is required (create one at ${createApiKeyUrl}).`;
          return undefined;
        },
      }),
    ).trim();
  }

  if (opts.offline) {
    return { apiKey, baseUrl, availableModels: fallbackModels(), includeStacks };
  }

  const spin = opts.json ? null : p.spinner();
  spin?.start(`Fetching available models from ${baseUrl}...`);
  const fetched = await fetchAdaptionModels({ apiKey, baseUrl, includeStacks });

  if (fetched.fromApi && fetched.models.length > 0) {
    spin?.stop(`Verified API key — found ${fetched.models.length} model(s).`);
    return { apiKey, baseUrl, availableModels: fetched.models, includeStacks };
  }

  spin?.stop(theme.warn(fetched.error || "Could not fetch models from Adaption API."));

  if (fetched.error?.includes("API key rejected")) {
    if (opts.yes) throw new Error(fetched.error);
    const proceed = assertNotCancelled(
      await p.confirm({
        message: 'API key was rejected. Continue anyway with built-in model catalog?',
        initialValue: false,
      }),
    );
    if (!proceed) {
      p.cancel('Please check your API key and try again.');
      process.exit(1);
    }
  } else if (!opts.json) {
    p.log.warn('Using built-in Adaption model catalog as fallback.');
  }

  return { apiKey, baseUrl, availableModels: fallbackModels(), includeStacks };
}

export async function selectModels(
  available: ModelInfo[],
  state: AdapterState,
  opts: GlobalCliOptions,
): Promise<{ selected: ModelInfo[]; defaultModel: ModelInfo }> {
  const byId = new Map(available.map((m) => [m.id, m]));

  let selectedIds: string[];
  if (opts.models.length > 0) {
    if (opts.models.includes('*') || opts.models.includes('all')) {
      selectedIds = available.map((m) => m.id);
    } else {
      selectedIds = opts.models;
    }
  } else if (opts.yes) {
    selectedIds =
      state.selectedModels.length > 0
        ? state.selectedModels
        : available.filter((m) => !m.isStack).map((m) => m.id);
  } else {
    const previous = state.selectedModels.filter((id) => byId.has(id));
    const initialValues =
      previous.length > 0
        ? previous
        : available
            .filter((m) => !m.isStack)
            .slice(0, 4)
            .map((m) => m.id);

    selectedIds = assertNotCancelled(
      await p.multiselect({
        message: 'Select the Adaption models to configure (space to toggle, enter to confirm):',
        options: available.map((m) => ({
          value: m.id,
          label: m.name === m.id ? m.id : `${m.name} (${m.id})`,
          hint: formatModelHint(m),
        })),
        initialValues,
        required: true,
      }),
    );
  }

  const selected: ModelInfo[] = selectedIds.map((id) => byId.get(id) ?? state.modelCache[id] ?? toModelInfo({ id }));
  if (selected.length === 0) {
    throw new Error('At least one model must be selected.');
  }

  let defaultId = opts.defaultModel;
  if (defaultId && !selected.some((m) => m.id === defaultId)) {
    const extra = byId.get(defaultId) ?? toModelInfo({ id: defaultId });
    selected.unshift(extra);
  }

  if (!defaultId) {
    if (selected.length === 1 || opts.yes) {
      defaultId =
        selected.find((m) => m.id === state.defaultModel)?.id ??
        selected.find((m) => m.id === 'glm-5.2')?.id ??
        selected[0].id;
    } else {
      const initial =
        selected.find((m) => m.id === state.defaultModel)?.id ??
        selected.find((m) => m.id === 'glm-5.2')?.id ??
        selected[0].id;
      defaultId = assertNotCancelled(
        await p.select({
          message: 'Choose your default model:',
          options: selected.map((m) => ({
            value: m.id,
            label: m.name === m.id ? m.id : `${m.name} (${m.id})`,
            hint: formatModelHint(m),
          })),
          initialValue: initial,
        }),
      );
    }
  }

  const defaultModel = selected.find((m) => m.id === defaultId) ?? selected[0];
  return { selected, defaultModel };
}

export async function selectClients(
  adapterDir: string,
  homeDir: string,
  state: AdapterState,
  opts: GlobalCliOptions,
  promptMessage = "Select coding agents / harnesses to configure:",
): Promise<ClientAdapter[]> {
  const all = getAllClients(adapterDir);
  const byId = new Map(all.map((c) => [c.id, c]));

  if (opts.clients.length > 0) {
    if (opts.clients.includes('*') || opts.clients.includes('all')) {
      return all;
    }
    const picked: ClientAdapter[] = [];
    for (const rawId of opts.clients) {
      const id = normalizeClientId(rawId);
      const client = byId.get(id);
      if (!client) {
        const known = all.map((c) => c.id).join(", ");
        throw new Error(`Unknown client "${id}". Available: ${known}`);
      }
      picked.push(client);
    }
    return picked;
  }

  const detectedMap = new Map(all.map((c) => [c.id, c.detect(homeDir)]));
  const sorted = [...all].sort((a, b) => {
    const aDet = detectedMap.get(a.id)?.installed ? 1 : 0;
    const bDet = detectedMap.get(b.id)?.installed ? 1 : 0;
    if (aDet !== bDet) return bDet - aDet;
    return 0;
  });

  if (opts.yes) {
    const configured = sorted.filter((c) => Boolean(state.clients[c.id]));
    if (configured.length > 0) return configured;
    const detected = sorted.filter((c) => detectedMap.get(c.id)?.installed);
    if (detected.length > 0) return detected;
    throw new Error('No clients detected. Pass --client <id> to choose clients explicitly.');
  }

  const preselected = sorted
    .filter((c) => Boolean(state.clients[c.id]) || detectedMap.get(c.id)?.installed)
    .map((c) => c.id);

  const ids = assertNotCancelled(
    await p.multiselect({
      message: promptMessage,
      options: sorted.map((c) => {
        const det = detectedMap.get(c.id)?.installed;
        const cfg = Boolean(state.clients[c.id]);
        const tags: string[] = [];
        if (det) tags.push('detected');
        if (cfg) tags.push('configured');
        if (c.isCustom) tags.push('custom');
        tags.push(c.mechanism);
        return {
          value: c.id,
          label: c.name,
          hint: tags.join(" · "),
        };
      }),
      initialValues: preselected,
      required: true,
    }),
  );

  return ids.map((id) => byId.get(id)!).filter(Boolean);
}

export async function promptClientAlias(
  client: ClientAdapter,
  previousAlias: string | undefined,
  opts: GlobalCliOptions,
): Promise<string | undefined> {
  if (!client.supportsAlias) return undefined;

  if (Object.prototype.hasOwnProperty.call(opts.aliases, client.id)) {
    const explicit = opts.aliases[client.id];
    return explicit === 'none' || explicit === '' ? undefined : explicit;
  }

  const defaultSideBySide = client.defaultAlias ?? `${client.id}-adaption`;
  const target = client.targetBinary ?? client.id;

  if (opts.yes) {
    return previousAlias ?? defaultSideBySide;
  }

  const choice = assertNotCancelled(
    await p.select({
      message: `How do you want to launch ${client.name} with Adaption?`,
      options: [
        {
          value: 'side-by-side',
          label: `Separate command: ${defaultSideBySide}`,
          hint: `keeps your existing \`${target}\` untouched`,
        },
        {
          value: 'override',
          label: `Alias existing \`${target}\` -> Adaption`,
          hint: `overrides \`${target}\` in shell (use \`command ${target}\` for stock)`,
        },
        {
          value: 'custom',
          label: 'Custom alias name...',
        },
        {
          value: 'none',
          label: 'No shell alias (wrapper script only)',
        },
      ],
      initialValue:
        previousAlias === target
          ? 'override'
          : previousAlias && previousAlias !== defaultSideBySide
            ? 'custom'
            : 'side-by-side',
    }),
  );

  if (choice === 'side-by-side') return defaultSideBySide;
  if (choice === 'override') return target;
  if (choice === 'none') return undefined;

  return assertNotCancelled(
    await p.text({
      message: `Alias name for ${client.name}:`,
      placeholder: defaultSideBySide,
      initialValue: previousAlias ?? defaultSideBySide,
      validate: validateAliasName,
    }),
  ).trim();
}

export async function promptClaudeTiers(
  selectedModels: ModelInfo[],
  defaultModel: ModelInfo,
  previous: ClaudeTierModels | undefined,
  opts: GlobalCliOptions,
): Promise<ClaudeTierModels> {
  const fastDefault = pickFastModelId(selectedModels, defaultModel.id);
  const autoTiers: ClaudeTierModels = {
    default: defaultModel.id,
    haiku: previous?.haiku && selectedModels.some((m) => m.id === previous.haiku) ? previous.haiku : fastDefault,
    sonnet: previous?.sonnet && selectedModels.some((m) => m.id === previous.sonnet) ? previous.sonnet : defaultModel.id,
    opus: previous?.opus && selectedModels.some((m) => m.id === previous.opus) ? previous.opus : defaultModel.id,
  };

  if (opts.yes || selectedModels.length <= 1) {
    return autoTiers;
  }

  const customize = assertNotCancelled(
    await p.confirm({
      message: `Claude Code model tiers (default=${autoTiers.default}, haiku=${autoTiers.haiku}). Customize Haiku/Sonnet/Opus mapping?`,
      initialValue: false,
    }),
  );

  if (!customize) return autoTiers;

  const modelOpts = selectedModels.map((m) => ({
    value: m.id,
    label: m.name === m.id ? m.id : `${m.name} (${m.id})`,
  }));

  const haiku = assertNotCancelled(
    await p.select({
      message: 'Claude Haiku slot (fast / subagents / compaction):',
      options: modelOpts,
      initialValue: autoTiers.haiku,
    }),
  );
  const sonnet = assertNotCancelled(
    await p.select({
      message: 'Claude Sonnet slot:',
      options: modelOpts,
      initialValue: autoTiers.sonnet,
    }),
  );
  const opus = assertNotCancelled(
    await p.select({
      message: 'Claude Opus slot:',
      options: modelOpts,
      initialValue: autoTiers.opus,
    }),
  );

  return { default: defaultModel.id, haiku, sonnet, opus };
}

export async function applyClientsAndPersist(params: {
  homeDir: string;
  cwd: string;
  adapterDir: string;
  state: AdapterState;
  apiKey: string;
  baseUrl: string;
  includeStacks: boolean;
  models: ModelInfo[];
  defaultModel: ModelInfo;
  clients: ClientAdapter[];
  aliasMap: Record<string, string | undefined>;
  claudeTiers?: ClaudeTierModels;
  opts: GlobalCliOptions;
}): Promise<{ results: ApplyResult[]; failures: ApplyFailure[]; shellRcModified: string[] }> {
  const { homeDir, cwd, adapterDir, state, apiKey, baseUrl, includeStacks, models, defaultModel, clients, aliasMap, claudeTiers, opts } = params;

  saveApiKey(adapterDir, apiKey, opts.dryRun);

  const results: ApplyResult[] = [];
  const failures: ApplyFailure[] = [];
  const now = new Date().toISOString();

  for (const client of clients) {
    try {
      const res = await client.apply({
        homeDir,
        cwd,
        adapterDir,
        apiKey,
        baseUrl,
        models,
        defaultModel,
        dryRun: opts.dryRun,
        interactive: !opts.yes && !opts.json && !opts.dryRun && Boolean(process.stdin.isTTY),
        aliasName: aliasMap[client.id],
        claudeTiers: client.id === 'claude' ? claudeTiers : undefined,
        scope: opts.scope,
        previousState: state.clients[client.id],
      });
      results.push(res);
      state.clients[client.id] = {
        id: client.id,
        configuredAt: now,
        files: res.filesWritten,
        wrapperPath: res.wrapperPath,
        aliasName: res.aliasName,
        targetBinary: res.targetBinary,
        ...(client.id === 'claude' && claudeTiers ? { claudeTiers } : {}),
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(res.managedModels ? { managedModels: res.managedModels } : {}),
      };
    } catch (err) {
      failures.push({
        clientId: client.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const shellRcModified: string[] = [];
  if (results.length > 0) {
    state.baseUrl = baseUrl;
    state.includeStacks = includeStacks;
    state.selectedModels = models.map((m) => m.id);
    state.defaultModel = defaultModel.id;
    for (const m of models) {
      state.modelCache[m.id] = m;
    }

    writeShellIntegrationFiles(adapterDir, state, opts.dryRun);
    writeState(adapterDir, state, opts.dryRun);

    if (!opts.noShell) {
      const detectedShells = detectUserShells(homeDir);
      let shouldWireShell = opts.yes;
      if (!opts.yes && detectedShells.length > 0) {
        const targets = detectedShells.map((s) => s.rcPath).join(", ");
        shouldWireShell = assertNotCancelled(
          await p.confirm({
            message: `Add Adaption Adapter shell integration (PATH, ADAPTION_API_KEY, aliases) to ${targets}?`,
            initialValue: true,
          }),
        );
      }
      if (shouldWireShell) {
        let rcStateChanged = false;
        for (const sh of detectedShells) {
          const { modified } = ensureShellRcSourced(sh.rcPath, sh.name, adapterDir, opts.dryRun);
          if (!state.shellRcFiles.includes(sh.rcPath)) {
            state.shellRcFiles.push(sh.rcPath);
            rcStateChanged = true;
          }
          if (modified) shellRcModified.push(sh.rcPath);
        }
        if (rcStateChanged) {
          writeState(adapterDir, state, opts.dryRun);
        }
      }
    }
  }

  return { results, failures, shellRcModified };
}

export function printApplySummary(
  results: ApplyResult[],
  shellRcModified: string[],
  opts: GlobalCliOptions,
  failures: ApplyFailure[] = [],
): void {
  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          dryRun: opts.dryRun,
          results,
          ...(failures.length > 0 ? { failures } : {}),
          shellRcModified,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${theme.sage("✓")} ${theme.bold(r.clientId)}`);
    for (const f of r.filesWritten) {
      lines.push(`  ${theme.muted("file")}   ${f}`);
    }
    if (r.aliasName) {
      lines.push(`  ${theme.muted("alias")}  ${theme.sky(r.aliasName)} ${theme.muted("→")} ${r.wrapperPath}`);
    }
    for (const b of r.backupsCreated) {
      lines.push(`  ${theme.muted("backup")} ${theme.muted(b)}`);
    }
    for (const n of r.notes) {
      lines.push(`  ${theme.muted("note")}   ${theme.silver(n)}`);
    }
  }

  for (const f of failures) {
    lines.push(`${theme.error("✗")} ${theme.bold(f.clientId)}`);
    lines.push(`  ${theme.muted("error")}  ${theme.error(f.error)}`);
  }

  if (shellRcModified.length > 0) {
    lines.push("");
    lines.push(`${theme.sage("✓")} Shell integration updated`);
    for (const rc of shellRcModified) {
      lines.push(`  ${rc}`);
    }
    lines.push(`  ${theme.warn("Reload your shell (e.g. `exec $SHELL`) to activate exports and aliases.")}`);
  }

  const title = opts.dryRun
    ? "Dry run — no files modified"
    : failures.length > 0
      ? results.length > 0
        ? "Configured clients (with errors)"
        : "Failed to configure clients"
      : "Configured clients";
  p.note(lines.join("\n"), title);
}
