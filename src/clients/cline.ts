import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { readJsoncFile, updateJsoncPath } from '../utils/fs.js';

export const clineAdapter: ClientAdapter = {
  id: 'cline',
  name: 'Cline CLI',
  description: 'Cline CLI (~/.cline/data/settings/providers.json, native Adaption provider)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('cline', [join(homeDir, '.cline')]);
  },

  async apply(ctx) {
    const providersPath = join(ctx.homeDir, '.cline', 'data', 'settings', 'providers.json');
    const entry = {
      settings: {
        provider: 'adaption',
        apiKey: ctx.apiKey,
        model: ctx.defaultModel.id,
        ...(ctx.defaultModel.reasoning ? { reasoning: { enabled: true, effort: 'medium' } } : {}),
      },
      updatedAt: new Date().toISOString(),
    };

    const backups: string[] = [];
    const first = updateJsoncPath(providersPath, ['providers', 'adaption'], entry, {
      dryRun: ctx.dryRun,
      mode: 0o600,
      initialContent: {
        version: 1,
        lastUsedProvider: 'adaption',
        modes: {},
        providers: {},
      },
    });
    if (first.backupPath) backups.push(first.backupPath);

    updateJsoncPath(providersPath, ['lastUsedProvider'], 'adaption', {
      dryRun: ctx.dryRun,
      backup: false,
      mode: 0o600,
    });

    return {
      clientId: this.id,
      filesWritten: [providersPath],
      backupsCreated: backups,
      notes: [`Run \`cline -P adaption -m ${ctx.defaultModel.id}\` (or \`cline -i\` for TUI).`],
    };
  },

  async remove(ctx) {
    const providersPath = join(ctx.homeDir, '.cline', 'data', 'settings', 'providers.json');
    if (!existsSync(providersPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const existing = readJsoncFile<{ lastUsedProvider?: string }>(providersPath);
    const res = updateJsoncPath(providersPath, ['providers', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
      mode: 0o600,
    });
    if (existing.data.lastUsedProvider === 'adaption') {
      updateJsoncPath(providersPath, ['lastUsedProvider'], 'cline', {
        dryRun: ctx.dryRun,
        backup: false,
        mode: 0o600,
      });
    }
    return {
      clientId: this.id,
      filesModified: res.changed ? [providersPath] : [],
      filesRemoved: [],
      notes: res.changed ? ['Removed providers.adaption from Cline CLI config.'] : [],
    };
  },
};
