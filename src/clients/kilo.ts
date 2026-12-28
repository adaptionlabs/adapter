import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BASE_URL } from '../catalog.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { readJsoncFile, updateJsoncPath } from '../utils/fs.js';

export const kiloAdapter: ClientAdapter = {
  id: 'kilo',
  name: 'Kilo Code',
  description: 'Kilo Code CLI (~/.config/kilo/kilo.jsonc, built-in Adaption + stacks provider)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('kilo', [join(homeDir, '.config', 'kilo')]);
  },

  async apply(ctx) {
    const configPath = join(ctx.homeDir, '.config', 'kilo', 'kilo.jsonc');
    const existing = readJsoncFile<{ model?: string }>(configPath);
    const backups: string[] = [];

    const stacks = ctx.models.filter((m) => m.isStack);
    const defaultModelRef = ctx.defaultModel.isStack
      ? `adaption-stacks/${ctx.defaultModel.id}`
      : `adaption/${ctx.defaultModel.id}`;

    let backedUp = false;
    const trackBackup = (b?: string) => {
      if (b && !backedUp) {
        backups.push(b);
        backedUp = true;
      }
    };

    if (!existing.data.model || existing.data.model.startsWith('adaption')) {
      const r = updateJsoncPath(configPath, ['model'], defaultModelRef, {
        dryRun: ctx.dryRun,
        initialContent: { $schema: 'https://app.kilo.ai/config.json' },
      });
      trackBackup(r.backupPath);
    }

    if (ctx.baseUrl !== DEFAULT_BASE_URL) {
      const modelsMap: Record<string, { name: string }> = {};
      for (const m of ctx.models.filter((x) => !x.isStack)) {
        modelsMap[m.id] = { name: m.name };
      }
      const r = updateJsoncPath(
        configPath,
        ['provider', 'adaption'],
        {
          name: 'Adaption',
          npm: '@ai-sdk/openai',
          env: ['ADAPTION_API_KEY'],
          options: { baseURL: ctx.baseUrl },
          models: modelsMap,
        },
        {
          dryRun: ctx.dryRun,
          backup: !backedUp,
          initialContent: { $schema: 'https://app.kilo.ai/config.json' },
        },
      );
      trackBackup(r.backupPath);
    }

    if (stacks.length > 0) {
      const stackModels: Record<string, { name: string }> = {};
      for (const s of stacks) {
        stackModels[s.id] = { name: s.name };
      }
      const r = updateJsoncPath(
        configPath,
        ['provider', 'adaption-stacks'],
        {
          name: 'Adaption stacks',
          npm: '@ai-sdk/openai',
          env: ['ADAPTION_API_KEY'],
          options: { baseURL: ctx.baseUrl },
          models: stackModels,
        },
        {
          dryRun: ctx.dryRun,
          backup: !backedUp,
          initialContent: { $schema: 'https://app.kilo.ai/config.json' },
        },
      );
      trackBackup(r.backupPath);
    }

    return {
      clientId: this.id,
      filesWritten: [configPath],
      backupsCreated: backups,
      notes: [
        `Kilo reads ADAPTION_API_KEY automatically. Run \`kilo run -m ${defaultModelRef} "..."\` or \`kilo config check\`.`,
      ],
    };
  },

  async remove(ctx) {
    const configPath = join(ctx.homeDir, '.config', 'kilo', 'kilo.jsonc');
    if (!existsSync(configPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const existing = readJsoncFile<{ model?: string }>(configPath);
    let changed = false;
    if (existing.data.model?.startsWith('adaption')) {
      const r = updateJsoncPath(configPath, ['model'], undefined, { dryRun: ctx.dryRun });
      changed ||= r.changed;
    }
    const r1 = updateJsoncPath(configPath, ['provider', 'adaption-stacks'], undefined, {
      dryRun: ctx.dryRun,
      backup: !changed,
    });
    changed ||= r1.changed;
    const r2 = updateJsoncPath(configPath, ['provider', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
      backup: !changed,
    });
    changed ||= r2.changed;

    return {
      clientId: this.id,
      filesModified: changed ? [configPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed Adaption settings from ~/.config/kilo/kilo.jsonc.'] : [],
    };
  },
};
