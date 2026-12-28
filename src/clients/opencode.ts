import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { readJsoncFile, updateJsoncPath } from '../utils/fs.js';

function resolveOpenCodePath(homeDir: string, cwd: string, scope: 'global' | 'project' = 'global'): string {
  if (scope === 'project') {
    const jsonc = join(cwd, 'opencode.jsonc');
    if (existsSync(jsonc)) return jsonc;
    return join(cwd, 'opencode.json');
  }
  const dir = join(homeDir, '.config', 'opencode');
  const jsonc = join(dir, 'opencode.jsonc');
  if (existsSync(jsonc)) return jsonc;
  return join(dir, 'opencode.json');
}

export const opencodeAdapter: ClientAdapter = {
  id: 'opencode',
  name: 'OpenCode',
  description: 'OpenCode (~/.config/opencode/opencode.json(c), Responses runtime)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('opencode', [join(homeDir, '.config', 'opencode')]);
  },

  async apply(ctx) {
    const configPath = resolveOpenCodePath(ctx.homeDir, ctx.cwd, ctx.scope);
    const modelsMap: Record<string, { name: string }> = {};
    for (const m of ctx.models) {
      modelsMap[m.id] = { name: m.name };
    }

    const provider = {
      name: 'Adaption',
      env: ['ADAPTION_API_KEY'],
      package: '@opencode/ai/providers/openai-compatible/responses',
      settings: {
        baseURL: ctx.baseUrl,
      },
      models: modelsMap,
    };

    const existing = readJsoncFile<{ model?: string }>(configPath);
    const backups: string[] = [];

    const first = updateJsoncPath(configPath, ['providers', 'adaption'], provider, {
      dryRun: ctx.dryRun,
      initialContent: {
        $schema: 'https://opencode.ai/config.json',
        providers: {},
      },
    });
    if (first.backupPath) backups.push(first.backupPath);

    if (!existing.data.model || existing.data.model.startsWith('adaption/')) {
      updateJsoncPath(configPath, ['model'], `adaption/${ctx.defaultModel.id}`, {
        dryRun: ctx.dryRun,
        backup: false,
      });
    }

    return {
      clientId: this.id,
      filesWritten: [configPath],
      backupsCreated: backups,
      notes: [`Run \`opencode\` and select \`adaption/${ctx.defaultModel.id}\` via \`/models\`.`],
    };
  },

  async remove(ctx) {
    const configPath =
      ctx.previousState?.files[0] ?? resolveOpenCodePath(ctx.homeDir, ctx.cwd, ctx.previousState?.scope);
    if (!existsSync(configPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const existing = readJsoncFile<{ model?: string }>(configPath);
    const res = updateJsoncPath(configPath, ['providers', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
    });
    if (existing.data.model?.startsWith('adaption/')) {
      updateJsoncPath(configPath, ['model'], undefined, { dryRun: ctx.dryRun, backup: false });
    }
    return {
      clientId: this.id,
      filesModified: res.changed ? [configPath] : [],
      filesRemoved: [],
      notes: res.changed ? [`Removed providers.adaption from ${configPath}.`] : [],
    };
  },
};
