import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClientAdapter, ModelInfo } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { updateJsoncPath } from '../utils/fs.js';

export function buildPiModels(models: ModelInfo[]) {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    input: m.vision ? ['text', 'image'] : ['text'],
    reasoning: m.reasoning,
    cost: m.cost,
    samplingParams: { temperature: m.temperature },
    ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
  }));
}

export const piAdapter: ClientAdapter = {
  id: 'pi',
  name: 'Pi',
  description: 'Pi coding agent (~/.pi/agent/models.json, OpenAI Responses API)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('pi', [join(homeDir, '.pi', 'agent')]);
  },

  async apply(ctx) {
    const modelsPath = join(ctx.homeDir, '.pi', 'agent', 'models.json');
    const provider = {
      name: 'Adaption',
      baseUrl: ctx.baseUrl,
      api: 'openai-responses',
      apiKey: '$ADAPTION_API_KEY',
      models: buildPiModels(ctx.models),
    };

    const { backupPath } = updateJsoncPath(modelsPath, ['providers', 'adaption'], provider, {
      dryRun: ctx.dryRun,
      initialContent: {
        $schema: 'https://pi.dev/schemas/models.schema.json',
        providers: {},
      },
    });

    return {
      clientId: this.id,
      filesWritten: [modelsPath],
      backupsCreated: backupPath ? [backupPath] : [],
      notes: [
        `Run \`pi --model adaption/${ctx.defaultModel.id}\` or select an Adaption model via \`/model\`.`,
      ],
    };
  },

  async remove(ctx) {
    const modelsPath = join(ctx.homeDir, '.pi', 'agent', 'models.json');
    if (!existsSync(modelsPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const { changed } = updateJsoncPath(modelsPath, ['providers', 'adaption'], undefined, {
      dryRun: ctx.dryRun,
    });
    return {
      clientId: this.id,
      filesModified: changed ? [modelsPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed providers.adaption from ~/.pi/agent/models.json.'] : [],
    };
  },
};
