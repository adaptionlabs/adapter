import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { updateJsoncPath } from '../utils/fs.js';

export const zedAdapter: ClientAdapter = {
  id: 'zed',
  name: 'Zed',
  description: 'Zed Editor (~/.config/zed/settings.json, openai_compatible.Adaption)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('zed', [join(homeDir, '.config', 'zed')]);
  },

  async apply(ctx) {
    const settingsPath = join(ctx.homeDir, '.config', 'zed', 'settings.json');
    const provider = {
      api_url: ctx.baseUrl,
      available_models: ctx.models.map((m) => ({
        name: m.id,
        display_name: m.name,
        max_tokens: m.contextWindow,
        max_output_tokens: m.maxTokens,
        // Zed assumes no image support unless told otherwise, and requires all four fields once
        // `capabilities` is present. The other three are Zed's own defaults.
        capabilities: {
          tools: true,
          images: m.vision,
          parallel_tool_calls: false,
          prompt_cache_key: false,
        },
      })),
    };

    const { backupPath } = updateJsoncPath(
      settingsPath,
      ['language_models', 'openai_compatible', 'Adaption'],
      provider,
      { dryRun: ctx.dryRun },
    );

    return {
      clientId: this.id,
      filesWritten: [settingsPath],
      backupsCreated: backupPath ? [backupPath] : [],
      notes: [
        'Open Zed Agent Panel -> Settings -> Adaption and enter your API key (or quit Zed and relaunch it from a shell where ADAPTION_API_KEY is set).',
      ],
    };
  },

  async remove(ctx) {
    const settingsPath = join(ctx.homeDir, '.config', 'zed', 'settings.json');
    if (!existsSync(settingsPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const { changed } = updateJsoncPath(
      settingsPath,
      ['language_models', 'openai_compatible', 'Adaption'],
      undefined,
      { dryRun: ctx.dryRun },
    );
    return {
      clientId: this.id,
      filesModified: changed ? [settingsPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed Adaption provider from ~/.config/zed/settings.json.'] : [],
    };
  },
};
