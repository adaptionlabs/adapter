import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pickFastModelId, toAnthropicBaseUrl } from '../catalog.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { ensureDir, expandHome, updateJsoncPath } from '../utils/fs.js';

export function resolveT3SettingsPath(homeDir: string): string {
  const baseDir = process.env.T3CODE_HOME?.trim()
    ? expandHome(process.env.T3CODE_HOME.trim(), homeDir)
    : join(homeDir, '.t3');
  return join(baseDir, 'userdata', 'settings.json');
}

export const t3codeAdapter: ClientAdapter = {
  id: 't3code',
  name: 'T3 Code',
  description: 'T3 Code (~/.t3/userdata/settings.json, dedicated Adaption provider instance)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    const paths = [join(homeDir, ".t3")];
    if (process.platform === 'darwin') {
      paths.push('/Applications/T3 Code.app', join(homeDir, 'Applications', 'T3 Code.app'));
    }
    return detectByBinaryOrPaths('t3', paths);
  },

  async apply(ctx) {
    const settingsPath = resolveT3SettingsPath(ctx.homeDir);
    const claudeHome = join(ctx.homeDir, '.claude-adaption');
    if (!ctx.dryRun) {
      ensureDir(claudeHome, 0o700);
    }

    const anthropicBase = toAnthropicBaseUrl(ctx.baseUrl);
    const fastModel = pickFastModelId(ctx.models, ctx.defaultModel.id);

    const instance = {
      driver: 'claudeAgent',
      displayName: 'Adaption',
      accentColor: '#52A6D4',
      enabled: true,
      environment: [
        { name: 'ANTHROPIC_BASE_URL', value: anthropicBase, sensitive: false },
        { name: 'ANTHROPIC_AUTH_TOKEN', value: ctx.apiKey, sensitive: true },
        { name: 'ANTHROPIC_API_KEY', value: '', sensitive: false },
        { name: 'ANTHROPIC_MODEL', value: ctx.defaultModel.id, sensitive: false },
        { name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: fastModel, sensitive: false },
        { name: 'ANTHROPIC_DEFAULT_SONNET_MODEL', value: ctx.defaultModel.id, sensitive: false },
        { name: 'ANTHROPIC_DEFAULT_OPUS_MODEL', value: ctx.defaultModel.id, sensitive: false },
      ],
      config: {
        enabled: true,
        homePath: '~/.claude-adaption',
        customModels: ctx.models.map((m) => ({
          slug: m.id,
          name: m.name,
        })),
      },
    };

    const { backupPath } = updateJsoncPath(settingsPath, ['providerInstances', 'adaption'], instance, {
      dryRun: ctx.dryRun,
      mode: 0o600,
      initialContent: { providerInstances: {} },
    });

    return {
      clientId: this.id,
      filesWritten: [settingsPath],
      backupsCreated: backupPath ? [backupPath] : [],
      notes: [
        `Added dedicated "Adaption" provider instance (claudeAgent, isolated CLAUDE_CONFIG_DIR ~/.claude-adaption) with ${ctx.models.length} custom model(s).`,
        'Open T3 Code -> Settings -> Providers -> Refresh providers (or restart T3 Code) to see Adaption in the model picker.',
        'Tip: T3 Code also automatically picks up Adaption models configured for Pi or OpenCode.',
      ],
    };
  },

  async remove(ctx) {
    const settingsPath = resolveT3SettingsPath(ctx.homeDir);
    if (!existsSync(settingsPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const { changed } = updateJsoncPath(settingsPath, ['providerInstances', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
      mode: 0o600,
    });
    return {
      clientId: this.id,
      filesModified: changed ? [settingsPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed providerInstances.adaption from T3 Code settings.json.'] : [],
    };
  },
};
