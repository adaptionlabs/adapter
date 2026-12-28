import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { removeWrapper, writeEnvWrapper } from '../shell.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { readJsoncFile, updateJsoncPath } from '../utils/fs.js';

export const aiderAdapter: ClientAdapter = {
  id: 'aider',
  name: 'Aider',
  description: 'Aider (env wrapper + optional alias + ~/.aider.model.metadata.json)',
  mechanism: 'hybrid',
  supportsAlias: true,
  defaultAlias: 'aider-adaption',
  targetBinary: 'aider',

  detect(homeDir) {
    return detectByBinaryOrPaths('aider', [join(homeDir, '.aider.conf.yml')]);
  },

  async apply(ctx) {
    const metadataPath = join(ctx.homeDir, '.aider.model.metadata.json');
    const backups: string[] = [];
    let backedUp = !existsSync(metadataPath);
    const existing = readJsoncFile(metadataPath).data;
    const managed = new Set(ctx.previousState?.managedModels ?? []);

    for (const m of ctx.models) {
      const key = `openai/${m.id}`;
      if (!Object.hasOwn(existing, key)) managed.add(key);
      const entry = {
        max_tokens: m.maxTokens,
        max_input_tokens: m.contextWindow,
        max_output_tokens: m.maxTokens,
        input_cost_per_token: m.cost.input / 1_000_000,
        output_cost_per_token: m.cost.output / 1_000_000,
        litellm_provider: 'openai',
        mode: 'chat',
        supports_vision: m.vision,
      };
      const r = updateJsoncPath(metadataPath, [key], entry, {
        dryRun: ctx.dryRun,
        backup: !backedUp,
      });
      if (r.backupPath) {
        backups.push(r.backupPath);
        backedUp = true;
      }
    }

    const wrapperName = 'aider-adaption';
    const wrapperPath = writeEnvWrapper({
      adapterDir: ctx.adapterDir,
      wrapperName,
      targetBinary: 'aider',
      apiKeyEnvVars: ['OPENAI_API_KEY'],
      env: {
        OPENAI_API_BASE: ctx.baseUrl,
      },
      args: ['--model', `openai/${ctx.defaultModel.id}`],
      dryRun: ctx.dryRun,
    });

    return {
      clientId: this.id,
      filesWritten: [metadataPath, wrapperPath],
      backupsCreated: backups,
      wrapperPath,
      wrapperName,
      aliasName: ctx.aliasName,
      targetBinary: 'aider',
      managedModels: [...managed],
      notes: [
        `Run \`${ctx.aliasName ?? wrapperName}\` (defaults to openai/${ctx.defaultModel.id}; pass --model openai/<id> to switch).`,
      ],
    };
  },

  async remove(ctx) {
    const wrapperPath = ctx.previousState?.wrapperPath ?? join(ctx.adapterDir, 'bin', 'aider-adaption');
    const removed = removeWrapper(wrapperPath, ctx.dryRun);
    const metadataPath = join(ctx.homeDir, '.aider.model.metadata.json');
    const notes: string[] = [];

    if (removed) {
      notes.push('Removed Aider Adaption wrapper.');
    }
    let metadataChanged = false;
    for (const key of ctx.previousState?.managedModels ?? []) {
      const { changed } = updateJsoncPath(metadataPath, [key], undefined, { dryRun: ctx.dryRun });
      metadataChanged ||= changed;
    }
    if (metadataChanged) {
      notes.push('Removed Adaption model entries from ~/.aider.model.metadata.json.');
    }

    return {
      clientId: this.id,
      filesModified: metadataChanged ? [metadataPath] : [],
      filesRemoved: removed ? [wrapperPath] : [],
      notes,
    };
  },
};
