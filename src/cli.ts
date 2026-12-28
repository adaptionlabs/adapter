import { BUILTIN_CLIENTS, normalizeClientId } from './clients/index.js';
import { renderAdaptionHeader, theme } from './theme.js';
import { runAddCommand } from './commands/add.js';
import { runAliasCommand } from './commands/alias.js';
import { runClientCommand } from './commands/client.js';
import { runRemoveCommand } from './commands/remove.js';
import { runSetupCommand } from './commands/setup.js';
import {
  CLI_VERSION,
  ClientApplyError,
  type GlobalCliOptions,
  validateAliasName,
  validateAliasOptions,
} from './commands/shared.js';
import { runStatusCommand } from './commands/status.js';
import { runSyncCommand } from './commands/sync.js';
import { getAdapterDir } from './state.js';
import { resolveHomeDir } from './utils/fs.js';

function formatClientList(): string {
  const ids = BUILTIN_CLIENTS.map((c) => c.id);
  const lines: string[] = [];
  let current = '';
  for (const id of ids) {
    const next = current ? `${current}, ${id}` : id;
    if (next.length > 68 && current) {
      lines.push(`${current},`);
      current = id;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.join('\n    ');
}

function printHelp(): void {
  const header = renderAdaptionHeader(CLI_VERSION, 'Configure coding agents with Adaption Inference.');
  const text = `${header}
  ${theme.blue("Usage")}
    ${theme.sky("adapter")} [command] [options]
    ${theme.muted("npx @adaptionlabs/adapter [command] [options]")}

  ${theme.blue("Commands")}
    ${theme.sky("setup")}                Interactive wizard: API key, models, clients & aliases ${theme.muted("(default)")}
    ${theme.sky("add")} [clients...]     Connect additional client(s) using your saved key & models
    ${theme.sky("sync")}                 Re-sync all configured clients ${theme.muted("(--refresh to re-fetch /models)")}
    ${theme.sky("alias")} [client] [as]  View or change the shell alias for a wrapper client
    ${theme.sky("client")} <subcmd>      Manage custom / future clients: list, add, remove
    ${theme.sky("status")}               Show saved API key status, models, clients & aliases
    ${theme.sky("remove")} [clients...]  Disconnect Adaption Inference from client(s) ${theme.muted("(or --all)")}

  ${theme.blue("Options")}
    ${theme.silver("-k, --api-key <key>")}         Adaption API key ${theme.muted("(or set ADAPTION_API_KEY)")}
    ${theme.silver("-b, --base-url <url>")}        Adaption API base URL
    ${theme.silver("-c, --client <id>")}           Client ID ${theme.muted('(repeatable / CSV; "*" for all)')}
    ${theme.silver("-m, --model <id>")}            Model ID ${theme.muted('(repeatable / CSV; "*" for all)')}
    ${theme.silver("--default-model <id>")}        Default model ID
    ${theme.silver("--alias <client=name>")}       Set alias ${theme.muted("(e.g. claude=claude or claude=none)")}
    ${theme.silver("--stacks")}                    Include account inference stacks ${theme.muted("(stack/<slug>)")}
    ${theme.silver("--scope <global|project>")}    Config scope for project-aware clients ${theme.muted("(opencode)")}
    ${theme.silver("--offline")}                   Use built-in model catalog without calling /models
    ${theme.silver("--refresh")}                   ${theme.muted("(sync)")} Re-fetch live model metadata from /models
    ${theme.silver("--all")}                       ${theme.muted("(remove)")} Disconnect all clients & shell integration
    ${theme.silver("--remove-key")}                ${theme.muted("(remove --all)")} Delete the saved API key file
    ${theme.silver("--none")}                      ${theme.muted("(alias)")} Remove the shell alias for the client
    ${theme.silver("--no-shell")}                  Do not modify ~/.zshrc / ~/.bashrc / fish conf.d
    ${theme.silver("-y, --yes")}                   Skip interactive prompts using defaults / flags
    ${theme.silver("--dry-run")}                   Preview changes without modifying any files
    ${theme.silver("--json")}                      Output machine-readable JSON
    ${theme.silver("-v, --version")}               Print version
    ${theme.silver("-h, --help")}                  Show this help

  ${theme.blue("Built-in clients")}
    ${formatClientList()}  ${theme.blush("+ custom via `adapter client add`")}

  ${theme.blue("Examples")}
    ${theme.muted("$")} npx @adaptionlabs/adapter
    ${theme.muted("$")} adapter setup -c claude,pi,opencode -m glm-5.2,glm-5.3-flash --alias claude=claude -y
    ${theme.muted("$")} adapter add cursor codex
    ${theme.muted("$")} adapter alias claude claude-adaption
    ${theme.muted("$")} adapter client add

`;
  process.stdout.write(text);
}

interface ParsedArgs {
  command: string;
  positionals: string[];
  opts: GlobalCliOptions & {
    help?: boolean;
    version?: boolean;
    refresh?: boolean;
    all?: boolean;
    removeKey?: boolean;
    none?: boolean;
  };
}

function pushCsv(target: string[], raw: string): void {
  for (const part of raw.split(",")) {
    const s = part.trim();
    if (s) target.push(s);
  }
}

export function parseArgs(argv: string[]): ParsedArgs {
  const opts: ParsedArgs["opts"] = {
    clients: [],
    models: [],
    aliases: {},
    offline: false,
    yes: false,
    dryRun: false,
    json: false,
    noShell: false,
  };
  const positionals: string[] = [];

  const takeValue = (flag: string, inline: string | undefined, idx: number): { value: string; nextIdx: number } => {
    if (inline !== undefined) return { value: inline, nextIdx: idx };
    const next = argv[idx + 1];
    if (next === undefined || next.startsWith("-")) {
      throw new Error(`Option ${flag} requires a value.`);
    }
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith("-") || raw === "-") {
      positionals.push(raw);
      continue;
    }

    const eq = raw.indexOf("=");
    const flag = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);

    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '-k':
      case '--api-key': {
        const r = takeValue(flag, inline, i);
        opts.apiKey = r.value;
        i = r.nextIdx;
        break;
      }
      case '-b':
      case '--base-url': {
        const r = takeValue(flag, inline, i);
        opts.baseUrl = r.value;
        i = r.nextIdx;
        break;
      }
      case '-c':
      case '--client':
      case '--clients': {
        const r = takeValue(flag, inline, i);
        pushCsv(opts.clients, r.value);
        i = r.nextIdx;
        break;
      }
      case '-m':
      case '--model':
      case '--models': {
        const r = takeValue(flag, inline, i);
        pushCsv(opts.models, r.value);
        i = r.nextIdx;
        break;
      }
      case '--default-model': {
        const r = takeValue(flag, inline, i);
        opts.defaultModel = r.value;
        i = r.nextIdx;
        break;
      }
      case '--alias': {
        const r = takeValue(flag, inline, i);
        const sep = r.value.indexOf("=");
        if (sep === -1) {
          throw new Error(`Invalid --alias "${r.value}". Expected format: --alias <client>=<aliasName>`);
        }
        const rawClientId = r.value.slice(0, sep).trim();
        if (!rawClientId) {
          throw new Error(`Invalid --alias "${r.value}". Client ID cannot be empty.`);
        }
        const cId = normalizeClientId(rawClientId);
        const aliasName = r.value.slice(sep + 1).trim();
        if (aliasName !== '' && aliasName !== 'none') {
          const err = validateAliasName(aliasName);
          if (err) {
            throw new Error(`Invalid --alias "${r.value}": ${err}`);
          }
        }
        opts.aliases[cId] = aliasName;
        i = r.nextIdx;
        break;
      }
      case '--scope': {
        const r = takeValue(flag, inline, i);
        if (r.value !== "global" && r.value !== "project") {
          throw new Error(`Invalid --scope "${r.value}". Use "global" or "project".`);
        }
        opts.scope = r.value;
        i = r.nextIdx;
        break;
      }
      case '--stacks':
        opts.includeStacks = true;
        break;
      case '--no-stacks':
        opts.includeStacks = false;
        break;
      case '--offline':
        opts.offline = true;
        break;
      case '--refresh':
        opts.refresh = true;
        break;
      case '--all':
        opts.all = true;
        break;
      case '--remove-key':
        opts.removeKey = true;
        break;
      case '--none':
        opts.none = true;
        break;
      case '--no-shell':
        opts.noShell = true;
        break;
      case '-y':
      case '--yes':
        opts.yes = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--json':
        opts.json = true;
        break;
      default:
        throw new Error(`Unknown option: ${flag}. Run with --help for usage.`);
    }
  }

  const validCommands = ['setup', 'add', 'sync', 'alias', 'client', 'status', 'remove'];
  const knownCommands = new Set([
    ...validCommands,
    'init',
    'clients',
    'rm',
  ]);

  let command = "setup";
  if (positionals.length > 0) {
    if (knownCommands.has(positionals[0])) {
      command = positionals.shift()!;
    } else if (!opts.help && !opts.version) {
      throw new Error(
        `Unknown command "${positionals[0]}". Valid commands: ${validCommands.join(', ')}. Run with --help for usage.`,
      );
    }
  }

  if (!opts.help && !opts.version) {
    switch (command) {
      case 'setup':
      case 'init':
      case 'sync':
      case 'status':
        if (positionals.length > 0) {
          throw new Error(
            `Unexpected argument(s) for "${command}": ${positionals.join(' ')}. Run with --help for usage.`,
          );
        }
        break;
      case 'alias':
        if (positionals.length > 2) {
          throw new Error(
            `Unexpected argument(s) for "alias": ${positionals.slice(2).join(' ')}. Run with --help for usage.`,
          );
        }
        break;
      case 'client':
      case 'clients': {
        const sub = positionals[0];
        if ((sub === 'list' || sub === 'ls') && positionals.length > 1) {
          throw new Error(
            `Unexpected argument(s) for "client ${sub}": ${positionals.slice(1).join(' ')}. Run with --help for usage.`,
          );
        }
        if ((sub === 'add' || sub === 'remove' || sub === 'rm') && positionals.length > 2) {
          throw new Error(
            `Unexpected argument(s) for "client ${sub}": ${positionals.slice(2).join(' ')}. Run with --help for usage.`,
          );
        }
        break;
      }
    }
  }

  return { command, positionals, opts };
}

async function main(): Promise<void> {
  const { command, positionals, opts } = parseArgs(process.argv.slice(2));

  if (opts.version) {
    process.stdout.write(`${CLI_VERSION}\n`);
    return;
  }
  if (opts.help) {
    printHelp();
    return;
  }

  if (Object.keys(opts.aliases).length > 0) {
    opts.aliases = validateAliasOptions(getAdapterDir(resolveHomeDir()), opts.aliases);
  }

  switch (command) {
    case 'setup':
    case 'init':
      await runSetupCommand(opts);
      break;
    case 'add':
      await runAddCommand(positionals, opts);
      break;
    case 'sync':
      await runSyncCommand(opts);
      break;
    case 'alias':
      await runAliasCommand(positionals, opts);
      break;
    case 'client':
    case 'clients':
      await runClientCommand(positionals[0], positionals.slice(1), opts);
      break;
    case 'status':
      await runStatusCommand(opts);
      break;
    case 'remove':
    case 'rm':
      await runRemoveCommand(positionals, opts);
      break;
  }
}

main().catch((err) => {
  if (err instanceof ClientApplyError && err.reported) {
    process.exit(1);
  }
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${theme.error("error:")} ${msg}\n`);
  process.exit(1);
});
