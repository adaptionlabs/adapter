import { join } from 'node:path';
import { splitHostAndBasePath } from '../catalog.js';
import { removeWrapper, writeEnvWrapper } from '../shell.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';

export const gooseAdapter: ClientAdapter = {
  id: 'goose',
  name: 'Goose',
  description: 'Block Goose (env wrapper + optional alias via OPENAI_HOST / OPENAI_BASE_PATH)',
  mechanism: 'env-wrapper',
  supportsAlias: true,
  defaultAlias: 'goose-adaption',
  targetBinary: 'goose',

  detect(homeDir) {
    return detectByBinaryOrPaths('goose', [join(homeDir, '.config', 'goose')]);
  },

  async apply(ctx) {
    const { host, basePath } = splitHostAndBasePath(ctx.baseUrl);
    const wrapperName = 'goose-adaption';
    const wrapperPath = writeEnvWrapper({
      adapterDir: ctx.adapterDir,
      wrapperName,
      targetBinary: 'goose',
      apiKeyEnvVars: ['OPENAI_API_KEY'],
      env: {
        GOOSE_PROVIDER: 'openai',
        OPENAI_HOST: host,
        OPENAI_BASE_PATH: basePath,
        GOOSE_MODEL: ctx.defaultModel.id,
      },
      dryRun: ctx.dryRun,
    });

    return {
      clientId: this.id,
      filesWritten: [wrapperPath],
      backupsCreated: [],
      wrapperPath,
      wrapperName,
      aliasName: ctx.aliasName,
      targetBinary: 'goose',
      notes: [
        `Run \`${ctx.aliasName ?? wrapperName} session\` (OPENAI_HOST=${host}, OPENAI_BASE_PATH=${basePath}, model=${ctx.defaultModel.id}).`,
      ],
    };
  },

  async remove(ctx) {
    const wrapperPath = ctx.previousState?.wrapperPath ?? join(ctx.adapterDir, 'bin', 'goose-adaption');
    const removed = removeWrapper(wrapperPath, ctx.dryRun);
    return {
      clientId: this.id,
      filesModified: [],
      filesRemoved: removed ? [wrapperPath] : [],
      notes: removed ? ['Removed Goose Adaption wrapper.'] : [],
    };
  },
};
