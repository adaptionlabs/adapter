import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isSeq, parseDocument, YAMLSeq } from 'yaml';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { atomicWriteFile } from '../utils/fs.js';

const DEFAULT_CONTINUE_YAML = 'name: Local Config\nversion: 1.0.0\nschema: v1\nmodels: []\n';

function isAdaptionNode(node: unknown): boolean {
  if (!isMap(node)) return false;
  const name = node.get('name');
  const apiBase = node.get('apiBase');
  return (
    (typeof name === 'string' && name.startsWith('Adaption / ')) ||
    (typeof apiBase === 'string' && apiBase.includes('adaptionlabs.ai'))
  );
}

export const continueAdapter: ClientAdapter = {
  id: 'continue',
  name: 'Continue',
  description: 'Continue IDE extension & CLI (~/.continue/config.yaml)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    return detectByBinaryOrPaths('cn', [join(homeDir, '.continue')]);
  },

  async apply(ctx) {
    const configPath = join(ctx.homeDir, '.continue', 'config.yaml');
    const fileExists = existsSync(configPath);
    const raw = fileExists ? readFileSync(configPath, 'utf8') : '';
    const doc = parseDocument(raw || DEFAULT_CONTINUE_YAML);
    if (doc.errors.length > 0) {
      throw new Error(`Could not parse YAML file ${configPath}: ${doc.errors[0].message}`);
    }

    if (!isMap(doc.contents)) {
      doc.contents = null;
      doc.set('name', 'Local Config');
      doc.set('version', '1.0.0');
      doc.set('schema', 'v1');
    }

    const existingModelsNode = doc.get('models', true);
    let modelsSeq: YAMLSeq;
    let alreadyHasAdaption = false;
    if (isSeq(existingModelsNode)) {
      modelsSeq = existingModelsNode;
      alreadyHasAdaption = modelsSeq.items.some((item) => isAdaptionNode(item));
      modelsSeq.items = modelsSeq.items.filter((item) => !isAdaptionNode(item));
    } else {
      modelsSeq = new YAMLSeq();
      doc.set('models', modelsSeq);
    }

    const adaptionEntries = ctx.models.map((m) => ({
      name: `Adaption / ${m.name}`,
      provider: 'openai',
      model: m.id,
      apiBase: ctx.baseUrl,
      apiKey: '${{ secrets.ADAPTION_API_KEY }}',
      roles: ['chat', 'edit', 'apply'],
      defaultCompletionOptions: {
        temperature: m.temperature,
        contextLength: m.contextWindow,
        maxTokens: m.maxTokens,
      },
    }));

    for (const entry of adaptionEntries) {
      modelsSeq.items.push(doc.createNode(entry));
    }
    if (modelsSeq.items.length > 0) {
      modelsSeq.flow = false;
    }

    const next = doc.toString();
    let backupPath: string | undefined;
    if (!fileExists || next !== raw) {
      const res = atomicWriteFile(configPath, next, {
        dryRun: ctx.dryRun,
        backup: fileExists && !alreadyHasAdaption,
      });
      backupPath = res.backupPath;
    }

    return {
      clientId: this.id,
      filesWritten: [configPath],
      backupsCreated: backupPath ? [backupPath] : [],
      notes: [
        `Added ${adaptionEntries.length} Adaption model(s) to ~/.continue/config.yaml (reads ADAPTION_API_KEY).`,
      ],
    };
  },

  async remove(ctx) {
    const configPath = join(ctx.homeDir, '.continue', 'config.yaml');
    if (!existsSync(configPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }
    const raw = readFileSync(configPath, 'utf8');
    const doc = parseDocument(raw);
    if (doc.errors.length > 0) {
      throw new Error(`Could not parse YAML file ${configPath}: ${doc.errors[0].message}`);
    }

    const modelsNode = doc.get('models', true);
    if (!isSeq(modelsNode)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }

    const nextItems = modelsNode.items.filter((item) => !isAdaptionNode(item));
    if (nextItems.length === modelsNode.items.length) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }

    modelsNode.items = nextItems;
    const next = doc.toString();
    if (next !== raw) {
      atomicWriteFile(configPath, next, { dryRun: ctx.dryRun, backup: false });
    }
    return {
      clientId: this.id,
      filesModified: [configPath],
      filesRemoved: [],
      notes: ['Removed Adaption models from ~/.continue/config.yaml.'],
    };
  },
};
