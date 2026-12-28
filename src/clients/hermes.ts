import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { atomicWriteFile } from '../utils/fs.js';

export const hermesAdapter: ClientAdapter = {
  id: 'hermes',
  name: 'Hermes Agent',
  description: 'Hermes Agent (~/.hermes/config.yaml, custom provider + Responses API)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('hermes', [join(homeDir, '.hermes')]);
  },

  async apply(ctx) {
    const configPath = join(ctx.homeDir, '.hermes', 'config.yaml');
    const fileExists = existsSync(configPath);
    const raw = fileExists ? readFileSync(configPath, 'utf8') : '';
    const doc = parseDocument(raw || "{}\n");
    if (doc.errors.length > 0) {
      throw new Error(`Could not parse YAML file ${configPath}: ${doc.errors[0].message}`);
    }

    const alreadyHasAdaption =
      doc.hasIn(['model', 'providers', 'adaption']) || doc.getIn(['model', 'provider']) === 'adaption';

    doc.setIn(['model', 'provider'], 'adaption');
    doc.setIn(['model', 'default'], ctx.defaultModel.id);
    doc.setIn(['model', 'base_url'], ctx.baseUrl);
    doc.setIn(['model', 'providers', 'adaption'], {
      base_url: ctx.baseUrl,
      api_mode: 'codex_responses',
      key_env: 'ADAPTION_API_KEY',
      model: ctx.defaultModel.id,
    });

    const next = doc.toString();
    let backupPath: string | undefined;
    if (!fileExists || next !== raw) {
      const res = atomicWriteFile(configPath, next, {
        dryRun: ctx.dryRun,
        backup: fileExists && !alreadyHasAdaption,
        mode: 0o600,
      });
      backupPath = res.backupPath;
    }

    return {
      clientId: this.id,
      filesWritten: [configPath],
      backupsCreated: backupPath ? [backupPath] : [],
      notes: [
        `Configured Hermes provider \`adaption\` (codex_responses) with default model \`${ctx.defaultModel.id}\`.`,
        'Run `hermes --provider adaption` or `hermes chat`.',
      ],
    };
  },

  async remove(ctx) {
    const configPath = join(ctx.homeDir, '.hermes', 'config.yaml');
    if (!existsSync(configPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const raw = readFileSync(configPath, 'utf8');
    const doc = parseDocument(raw);
    if (doc.errors.length > 0) {
      throw new Error(`Could not parse YAML file ${configPath}: ${doc.errors[0].message}`);
    }

    const adaptionBaseUrl = doc.getIn(['model', 'providers', 'adaption', 'base_url']);
    const adaptionModel = doc.getIn(['model', 'providers', 'adaption', 'model']);
    const isOurProvider = doc.getIn(['model', 'provider']) === 'adaption';

    let changed = doc.deleteIn(['model', 'providers', 'adaption']);
    if (isOurProvider) {
      doc.setIn(['model', 'provider'], 'auto');
      changed = true;
      if (typeof adaptionBaseUrl === 'string' && doc.getIn(['model', 'base_url']) === adaptionBaseUrl) {
        if (doc.deleteIn(['model', 'base_url'])) changed = true;
      }
      if (typeof adaptionModel === 'string' && doc.getIn(['model', 'default']) === adaptionModel) {
        if (doc.deleteIn(['model', 'default'])) changed = true;
      }
    }

    if (changed) {
      const next = doc.toString();
      if (next !== raw) {
        atomicWriteFile(configPath, next, { dryRun: ctx.dryRun, backup: false, mode: 0o600 });
      }
    }
    return {
      clientId: this.id,
      filesModified: changed ? [configPath] : [],
      filesRemoved: [],
      notes: changed ? ['Removed Adaption settings from ~/.hermes/config.yaml.'] : [],
    };
  },
};
