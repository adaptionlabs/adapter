import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { readJsoncFile, updateJsoncPath } from '../utils/fs.js';

export const openclawAdapter: ClientAdapter = {
  id: 'openclaw',
  name: 'OpenClaw',
  description: 'OpenClaw (~/.openclaw/openclaw.json, Chat Completions + compat flags)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('openclaw', [join(homeDir, '.openclaw')]);
  },

  async apply(ctx) {
    const configPath = join(ctx.homeDir, '.openclaw', 'openclaw.json');
    const existing = readJsoncFile<{ agents?: { defaults?: { model?: { primary?: string } } } }>(configPath);
    const backups: string[] = [];

    // Note: OpenClaw 2026.11.6 rejects a `name` key on the provider block (only valid on model entries).
    const writtenModels = ctx.models.filter((m) => !m.isStack);
    const provider = {
      baseUrl: ctx.baseUrl,
      apiKey: '${ADAPTION_API_KEY}',
      api: 'openai-completions',
      models: writtenModels.map((m) => {
        const compat: Record<string, unknown> = {
          supportsUsageInStreaming: true,
        };
        if (m.requiresReasoningContentOnAssistantMessages) {
          compat.requiresReasoningContentOnAssistantMessages = true;
        }
        if (m.supportedReasoningEfforts) {
          compat.supportedReasoningEfforts = m.supportedReasoningEfforts;
        }
        return {
          id: m.id,
          name: m.name,
          ...(m.reasoning ? { reasoning: true } : {}),
          input: m.vision ? ['text', 'image'] : ['text'],
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          cost: m.cost,
          compat,
        };
      }),
    };

    const first = updateJsoncPath(configPath, ['models', 'providers', 'adaption'], provider, {
      dryRun: ctx.dryRun,
      initialContent: { models: { providers: {} } },
    });
    if (first.backupPath) backups.push(first.backupPath);

    const primaryModel = writtenModels.find((m) => m.id === ctx.defaultModel.id) ?? writtenModels[0];
    const primary = existing.data.agents?.defaults?.model?.primary;
    if (primaryModel) {
      if (!primary || primary.startsWith('adaption/')) {
        updateJsoncPath(
          configPath,
          ['agents', 'defaults', 'model', 'primary'],
          `adaption/${primaryModel.id}`,
          { dryRun: ctx.dryRun, backup: false },
        );
      }
    } else if (primary?.startsWith('adaption/')) {
      updateJsoncPath(configPath, ['agents', 'defaults', 'model', 'primary'], undefined, {
        dryRun: ctx.dryRun,
        backup: false,
      });
    }

    return {
      clientId: this.id,
      filesWritten: [configPath],
      backupsCreated: backups,
      notes: ['Run `openclaw config validate` then `openclaw models list --provider adaption`.'],
    };
  },

  async remove(ctx) {
    const configPath = join(ctx.homeDir, '.openclaw', 'openclaw.json');
    if (!existsSync(configPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const existing = readJsoncFile<{ agents?: { defaults?: { model?: { primary?: string } } } }>(configPath);
    const res = updateJsoncPath(configPath, ['models', 'providers', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
    });
    let changed = res.changed;
    if (existing.data.agents?.defaults?.model?.primary?.startsWith('adaption/')) {
      const primaryRes = updateJsoncPath(
        configPath,
        ['agents', 'defaults', 'model', 'primary'],
        undefined,
        { dryRun: ctx.dryRun, backup: !changed },
      );
      changed ||= primaryRes.changed;
    }
    return {
      clientId: this.id,
      filesModified: changed ? [configPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed Adaption settings from ~/.openclaw/openclaw.json.'] : [],
    };
  },
};
