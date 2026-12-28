import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { removeWrapper, writeEnvWrapper } from '../shell.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { atomicWriteFile } from '../utils/fs.js';

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export const codexAdapter: ClientAdapter = {
  id: 'codex',
  name: 'Codex CLI',
  description: 'OpenAI Codex CLI (~/.codex/adaption.config.toml profile + optional alias)',
  mechanism: 'hybrid',
  supportsAlias: true,
  defaultAlias: 'codex-adaption',
  targetBinary: 'codex',

  detect(homeDir) {
    return detectByBinaryOrPaths('codex', [join(homeDir, '.codex')]);
  },

  async apply(ctx) {
    const profilePath = join(ctx.homeDir, '.codex', 'adaption.config.toml');
    const toml = [
      '# Managed by adaption-adapter (opt in with: codex -p adaption)',
      'model_provider = "adaption"',
      `model = ${tomlString(ctx.defaultModel.id)}`,
      `model_context_window = ${ctx.defaultModel.contextWindow}`,
      'web_search = "disabled"',
      '',
      '[model_providers.adaption]',
      'name = "Adaption"',
      `base_url = ${tomlString(ctx.baseUrl)}`,
      'env_key = "ADAPTION_API_KEY"',
      'wire_api = "responses"',
      '',
    ].join('\n');

    const fileExists = existsSync(profilePath);
    const existing = fileExists ? readFileSync(profilePath, 'utf8') : undefined;
    const alreadyHasAdaption =
      existing !== undefined &&
      (existing.includes('# Managed by adaption-adapter') || existing.includes('[model_providers.adaption]'));

    let backupPath: string | undefined;
    if (existing !== toml) {
      const res = atomicWriteFile(profilePath, toml, {
        dryRun: ctx.dryRun,
        backup: fileExists && !alreadyHasAdaption,
      });
      backupPath = res.backupPath;
    }

    const wrapperName = 'codex-adaption';
    const wrapperPath = writeEnvWrapper({
      adapterDir: ctx.adapterDir,
      wrapperName,
      targetBinary: 'codex',
      apiKeyEnvVars: ['ADAPTION_API_KEY'],
      env: {},
      args: ['-p', 'adaption'],
      dryRun: ctx.dryRun,
    });

    const notes = [
      `Profile written to ${profilePath} (web_search disabled for Adaption compatibility).`,
      `Start with \`codex -p adaption\` or \`${ctx.aliasName ?? wrapperName}\`.`,
    ];

    return {
      clientId: this.id,
      filesWritten: [profilePath, wrapperPath],
      backupsCreated: backupPath ? [backupPath] : [],
      wrapperPath,
      wrapperName,
      aliasName: ctx.aliasName,
      targetBinary: 'codex',
      notes,
    };
  },

  async remove(ctx) {
    const profilePath = join(ctx.homeDir, '.codex', 'adaption.config.toml');
    const wrapperPath = ctx.previousState?.wrapperPath ?? join(ctx.adapterDir, 'bin', 'codex-adaption');
    const filesRemoved: string[] = [];

    if (existsSync(profilePath)) {
      if (!ctx.dryRun) rmSync(profilePath, { force: true });
      filesRemoved.push(profilePath);
    }
    if (removeWrapper(wrapperPath, ctx.dryRun)) {
      filesRemoved.push(wrapperPath);
    }

    return {
      clientId: this.id,
      filesModified: [],
      filesRemoved,
      notes: filesRemoved.length ? ['Removed Codex Adaption profile and wrapper.'] : [],
    };
  },
};
