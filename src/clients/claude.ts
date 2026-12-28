import { join } from 'node:path';
import { pickFastModelId, toAnthropicBaseUrl } from '../catalog.js';
import { removeWrapper, writeEnvWrapper } from '../shell.js';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';

export const claudeAdapter: ClientAdapter = {
  id: 'claude',
  name: 'Claude Code',
  description: 'Anthropic Messages API via env wrapper + optional alias (ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN)',
  mechanism: 'env-wrapper',
  supportsAlias: true,
  defaultAlias: 'claude-adaption',
  targetBinary: 'claude',

  detect(homeDir) {
    return detectByBinaryOrPaths('claude', [join(homeDir, '.claude')]);
  },

  async apply(ctx) {
    const tiers = ctx.claudeTiers ?? {
      default: ctx.defaultModel.id,
      haiku: pickFastModelId(ctx.models, ctx.defaultModel.id),
      sonnet: ctx.defaultModel.id,
      opus: ctx.defaultModel.id,
    };

    const anthropicBase = toAnthropicBaseUrl(ctx.baseUrl);
    const wrapperName = 'claude-adaption';

    const env: Record<string, string> = {
      ANTHROPIC_BASE_URL: anthropicBase,
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: tiers.default,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: tiers.haiku ?? tiers.default,
      ANTHROPIC_DEFAULT_SONNET_MODEL: tiers.sonnet ?? tiers.default,
      ANTHROPIC_DEFAULT_OPUS_MODEL: tiers.opus ?? tiers.default,
    };

    const wrapperPath = writeEnvWrapper({
      adapterDir: ctx.adapterDir,
      wrapperName,
      targetBinary: 'claude',
      apiKeyEnvVars: ['ANTHROPIC_AUTH_TOKEN'],
      env,
      dryRun: ctx.dryRun,
    });

    const notes: string[] = [
      `Endpoint: ${anthropicBase}/v1/messages (Bearer auth via ANTHROPIC_AUTH_TOKEN)`,
      `Models: default=${tiers.default}, haiku=${env.ANTHROPIC_DEFAULT_HAIKU_MODEL}, sonnet=${env.ANTHROPIC_DEFAULT_SONNET_MODEL}, opus=${env.ANTHROPIC_DEFAULT_OPUS_MODEL}`,
    ];

    if (ctx.aliasName === 'claude') {
      notes.push('Aliased `claude` -> Adaption wrapper. Run `command claude` to use stock Anthropic Claude.');
    } else if (ctx.aliasName) {
      notes.push(`Run \`${ctx.aliasName}\` to launch Claude Code on Adaption Inference.`);
    } else {
      notes.push(`Run \`${wrapperPath}\` (or add ${ctx.adapterDir}/bin to PATH and run \`${wrapperName}\`).`);
    }

    return {
      clientId: this.id,
      filesWritten: [wrapperPath],
      backupsCreated: [],
      wrapperPath,
      wrapperName,
      aliasName: ctx.aliasName,
      targetBinary: 'claude',
      notes,
    };
  },

  async remove(ctx) {
    const wrapperPath = ctx.previousState?.wrapperPath ?? join(ctx.adapterDir, 'bin', 'claude-adaption');
    const removed = removeWrapper(wrapperPath, ctx.dryRun);
    return {
      clientId: this.id,
      filesModified: [],
      filesRemoved: removed ? [wrapperPath] : [],
      notes: removed ? ['Removed Claude Code Adaption wrapper.'] : ['No Claude Code wrapper found.'],
    };
  },
};
