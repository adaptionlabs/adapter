import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { toAnthropicBaseUrl } from '../catalog.js';
import { removeWrapper, writeEnvWrapper } from '../shell.js';
import type { ApplyContext, ClientAdapter, CustomClientDefinition } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { expandHome, updateJsoncPath } from '../utils/fs.js';

function interpolateString(template: string, ctx: ApplyContext): string {
  return template
    .replaceAll('{{apiKey}}', ctx.apiKey)
    .replaceAll('{{baseUrl}}', ctx.baseUrl)
    .replaceAll('{{anthropicBaseUrl}}', toAnthropicBaseUrl(ctx.baseUrl))
    .replaceAll('{{defaultModel}}', ctx.defaultModel.id)
    .replaceAll('{{modelsCsv}}', ctx.models.map((m) => m.id).join(','));
}

function interpolateValue(value: unknown, ctx: ApplyContext): unknown {
  if (typeof value === 'string') {
    if (value === '{{modelsArray}}') {
      return ctx.models.map((m) => ({
        id: m.id,
        name: m.name,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        temperature: m.temperature,
      }));
    }
    if (value === '{{modelsMap}}') {
      const map: Record<string, { name: string }> = {};
      for (const m of ctx.models) map[m.id] = { name: m.name };
      return map;
    }
    return interpolateString(value, ctx);
  }
  if (Array.isArray(value)) {
    return value.map((v) => interpolateValue(v, ctx));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = interpolateValue(v, ctx);
    }
    return out;
  }
  return value;
}

function templateContainsApiKey(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.includes('{{apiKey}}');
  }
  if (Array.isArray(value)) {
    return value.some(templateContainsApiKey);
  }
  if (value && typeof value === 'object') {
    return Object.values(value).some(templateContainsApiKey);
  }
  return false;
}

export function createCustomClientAdapter(def: CustomClientDefinition): ClientAdapter {
  if (def.type === 'env-wrapper') {
    const wrapperName = `${def.id}-adaption`;
    return {
      id: def.id,
      name: def.name,
      description: def.description || `Custom env-wrapper client (${def.binary})`,
      mechanism: 'env-wrapper',
      supportsAlias: true,
      defaultAlias: def.defaultAlias,
      targetBinary: def.binary,
      isCustom: true,

      detect(homeDir) {
        const paths = (def.detectPaths ?? []).map((p) => expandHome(p, homeDir));
        return detectByBinaryOrPaths(def.binary, paths);
      },

      async apply(ctx) {
        const apiKeyEnvVars: string[] = [];
        const staticEnv: Record<string, string> = {};

        for (const [k, v] of Object.entries(def.env)) {
          if (v.trim() === '{{apiKey}}') {
            apiKeyEnvVars.push(k);
          } else {
            staticEnv[k] = interpolateString(v, ctx);
          }
        }
        if (apiKeyEnvVars.length === 0) {
          apiKeyEnvVars.push('ADAPTION_API_KEY');
        }

        const args = (def.args ?? []).map((a) => interpolateString(a, ctx));
        const wrapperPath = writeEnvWrapper({
          adapterDir: ctx.adapterDir,
          wrapperName,
          targetBinary: def.binary,
          apiKeyEnvVars,
          env: staticEnv,
          args,
          dryRun: ctx.dryRun,
        });

        return {
          clientId: def.id,
          filesWritten: [wrapperPath],
          backupsCreated: [],
          wrapperPath,
          wrapperName,
          aliasName: ctx.aliasName,
          targetBinary: def.binary,
          notes: [`Custom wrapper ready: run \`${ctx.aliasName ?? wrapperName}\`.`],
        };
      },

      async remove(ctx) {
        const wrapperPath = ctx.previousState?.wrapperPath ?? join(ctx.adapterDir, 'bin', wrapperName);
        const removed = removeWrapper(wrapperPath, ctx.dryRun);
        return {
          clientId: def.id,
          filesModified: [],
          filesRemoved: removed ? [wrapperPath] : [],
          notes: removed ? [`Removed custom wrapper ${wrapperPath}.`] : [],
        };
      },
    };
  }

  // json-config custom client
  const jsonPath = def.mergeKey.split(".").filter(Boolean);
  const writesPlaintextApiKey = templateContainsApiKey(def.template);
  const fileMode = writesPlaintextApiKey ? 0o600 : undefined;
  return {
    id: def.id,
    name: def.name,
    description: def.description || `Custom JSON config client (${def.configPath})`,
    mechanism: 'config',
    supportsAlias: false,
    isCustom: true,

    detect(homeDir) {
      return detectByBinaryOrPaths(def.binary, [expandHome(def.configPath, homeDir)]);
    },

    async apply(ctx) {
      const targetPath = expandHome(def.configPath, ctx.homeDir);
      const rendered = interpolateValue(def.template, ctx);
      const { backupPath } = updateJsoncPath(targetPath, jsonPath, rendered, {
        dryRun: ctx.dryRun,
        ...(fileMode !== undefined ? { mode: fileMode } : {}),
      });
      return {
        clientId: def.id,
        filesWritten: [targetPath],
        backupsCreated: backupPath ? [backupPath] : [],
        notes: [`Updated ${def.mergeKey} in ${targetPath}.`],
      };
    },

    async remove(ctx) {
      const targetPath = expandHome(def.configPath, ctx.homeDir);
      if (!existsSync(targetPath)) {
        return { clientId: def.id, filesModified: [], filesRemoved: [], notes: [] };
      }
      const { changed } = updateJsoncPath(targetPath, jsonPath, undefined, {
        dryRun: ctx.dryRun,
        ...(fileMode !== undefined ? { mode: fileMode } : {}),
      });
      return {
        clientId: def.id,
        filesModified: changed ? [targetPath] : [],
        filesRemoved: [],
        notes: changed ? [`Removed ${def.mergeKey} from ${targetPath}.`] : [],
      };
    },
  };
}
