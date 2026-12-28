# Adaption Adapter

Interactive CLI to configure coding agents and harnesses with [Adaption Inference](https://adaptionlabs.ai) in one flow — bring your API key, pick your models, choose your clients, and optionally alias your existing commands.

## Quick start

Requires Node.js 22.18+.

**Platform support:** macOS and Linux are supported. Windows is not supported yet outside WSL (wrapper scripts and shell integration use POSIX `sh`).

Run the interactive wizard without installing:

```bash
npx @adaptionlabs/adapter
```

Or install globally:

```bash
npm install -g @adaptionlabs/adapter
adapter
```

### Install from source

Requires [pnpm](https://pnpm.io):

```bash
git clone https://github.com/adaptionlabs/adapter.git
cd adapter
pnpm install
pnpm run build
pnpm link --global
```

## Supported clients

| Client | ID | How it is configured |
| --- | --- | --- |
| **Claude Code** | `claude` | Env wrapper + optional alias (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`, Haiku/Sonnet/Opus tier slots) |
| **Pi** | `pi` | Merges `providers.adaption` into `~/.pi/agent/models.json` (OpenAI Responses API) |
| **Pi Roam** | `pi-roam` (`roam`) | Merges `providers.Adaption` into `~/.config/pi/server/<name>/models.json` (OpenAI Responses API, live-reloaded) |
| **OpenCode** | `opencode` | Merges `providers.adaption` into `~/.config/opencode/opencode.json(c)` (Responses runtime; global or `--scope project`) |
| **Codex CLI** | `codex` | Writes `~/.codex/adaption.config.toml` (`web_search = "disabled"`, `wire_api = "responses"`) + wrapper & optional alias |
| **Cursor (Grok Build)** | `cursor` (`grok-build`) | Registers selected models in `state.vscdb`, opens the app, and walks you through pasting the API key & Base URL via clipboard |
| **T3 Code** | `t3code` | Adds dedicated `providerInstances.adaption` (`claudeAgent`, isolated `~/.claude-adaption`, custom models) in `~/.t3/userdata/settings.json` |
| **Cline CLI** | `cline` | Merges native `providers.adaption` into `~/.cline/data/settings/providers.json` (`0600`) |
| **Kilo Code** | `kilo` | Updates `~/.config/kilo/kilo.jsonc` (built-in `adaption` + `adaption-stacks` Responses provider) |
| **OpenClaw** | `openclaw` | Merges `models.providers.adaption` into `~/.openclaw/openclaw.json` with model `compat` flags |
| **Hermes Agent** | `hermes` | Comment-preserving update to `~/.hermes/config.yaml` (`model.providers.adaption`, `codex_responses`) |
| **Aider** | `aider` | Env wrapper + optional alias (`OPENAI_API_BASE`, `OPENAI_API_KEY`) + `~/.aider.model.metadata.json` |
| **Continue** | `continue` | Merges Adaption models into `~/.continue/config.yaml` |
| **Goose** | `goose` | Env wrapper + optional alias (`GOOSE_PROVIDER=openai`, `OPENAI_HOST`, `OPENAI_BASE_PATH`, `GOOSE_MODEL`) |
| **Zed** | `zed` | Merges `language_models.openai_compatible.Adaption` into `~/.config/zed/settings.json` |
| **Custom / future clients** | `adapter client add` | Define your own `env-wrapper` or `json-config` client in `~/.config/adaption-adapter/clients.json` |

### Delta (manual setup)

[Delta](https://delta.dev) keeps custom providers in your Delta account, not in a config file, so `adapter` can't set it up for you. To connect it yourself:

1. In Delta, open **Settings > LLM Providers** and choose **Add Provider**.
2. Name it `Adaption` and set **API URL** to `https://api.prod.adaptionlabs.ai/api/v1`.
3. Paste your Adaption API key and set **API mode** to **OpenAI Responses**.
4. Check the models Delta finds, or add them by ID, then choose **Save provider**.

Delta stores the key in your account and syncs it across your devices. It also assumes every custom model accepts images, but some, such as `glm-5.2`, are text-only.

## Commands

```bash
adapter                          # Interactive setup wizard
adapter add [clients...]         # Connect additional client(s) later using saved key & models
adapter sync [--refresh]         # Re-sync all configured clients after model/key updates
adapter alias [client] [name]    # Set, change, or remove (--none) shell alias for a wrapper client
adapter client list              # List built-in & custom clients with detection status
adapter client add               # Interactively register a new custom/future client
adapter client remove <id>       # Delete a custom client definition
adapter status                   # Show API key status, selected models, configured clients & aliases
adapter remove [clients...]      # Disconnect Adaption from specific client(s) (or --all)
```

## Non-interactive / CI usage

```bash
adapter setup \
  --api-key "$ADAPTION_API_KEY" \
  --client claude,pi,opencode,cursor \
  --model glm-5.2,glm-5.3-flash,deepseek-v4.1-flash-1017 \
  --default-model glm-5.2 \
  --alias claude=claude-adaption \
  --yes
```

Use `--dry-run` to preview changes without writing files, and `--json` for machine-readable output.

### Environment variables

- `ADAPTION_API_KEY` — API key used when `--api-key` is not passed (also read by configured clients and wrappers).
- `ADAPTION_API_BASE` — Overrides the default Adaption API base URL (`https://api.prod.adaptionlabs.ai/api/v1`) when `--base-url` is not passed.
- `ADAPTION_ADAPTER_HOME` — Overrides the adapter config/state directory (defaults to `~/.config/adaption-adapter`).

## Aliasing & security

- Your API key is saved in `~/.config/adaption-adapter/api-key` with `0600` permissions (never embedded in `.zshrc`, `.bashrc`, fish config, or wrapper scripts).
- Some clients require the key in their own settings files: **Cline CLI** (`~/.cline/data/settings/providers.json`, `0600`), **T3 Code** (`~/.t3/userdata/settings.json`, `0600`), and any custom `json-config` client whose template uses `{{apiKey}}`.
- When shell integration is enabled (the default unless `--no-shell` is passed), `~/.config/adaption-adapter/shell.sh` / `shell.fish` reads the `0600` key file and exports `ADAPTION_API_KEY` in new shells.
- Wrapper scripts in `~/.config/adaption-adapter/bin/` read `$ADAPTION_API_KEY` or the `0600` key file at launch and strip the wrapper directory from `PATH` before `exec`, so aliasing an existing command (e.g. `alias claude=.../claude-adaption`) never recurses. Run `command claude` anytime to invoke the original binary.
- Existing config files are backed up to `<file>.adaption-backup-<timestamp>` once, before Adaption is first added to them (subsequent updates do not create additional backups).

## Custom / future clients

Run `adapter client add` or edit `~/.config/adaption-adapter/clients.json` directly:

```json
{
  "version": 1,
  "clients": [
    {
      "id": "my-agent",
      "name": "My Agent",
      "type": "env-wrapper",
      "binary": "my-agent",
      "defaultAlias": "my-agent-adaption",
      "env": {
        "OPENAI_API_KEY": "{{apiKey}}",
        "OPENAI_BASE_URL": "{{baseUrl}}",
        "MY_AGENT_MODEL": "{{defaultModel}}"
      }
    }
  ]
}
```

Supported template variables: `{{apiKey}}`, `{{baseUrl}}`, `{{anthropicBaseUrl}}`, `{{defaultModel}}`, `{{modelsCsv}}`, and (for `json-config`) `{{modelsArray}}` and `{{modelsMap}}`.

## Development

Build before running tests — CLI integration tests execute the built `dist/cli.js`:

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm test
```
