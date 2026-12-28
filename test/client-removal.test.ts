import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_BASE_URL, toModelInfo } from '../src/catalog.js';
import { aiderAdapter } from '../src/clients/aider.js';
import { claudeAdapter } from '../src/clients/claude.js';
import { codexAdapter } from '../src/clients/codex.js';
import { continueAdapter } from '../src/clients/continue.js';
import { cursorAdapter, resolveCursorStateDbPath } from '../src/clients/cursor.js';
import { hermesAdapter } from '../src/clients/hermes.js';
import { openclawAdapter } from '../src/clients/openclaw.js';
import type { ApplyContext } from '../src/types.js';

const HOSTED_MODEL = toModelInfo({ id: 'glm-5.2', display_name: 'GLM 5.2' });
const FAST_MODEL = toModelInfo({ id: 'glm-5.3-flash', display_name: 'GLM 5.3 Flash' });
const STACK_MODEL = toModelInfo({ id: 'stack/support-bot', display_name: 'Support Bot' });

function makeCtx(tmp: string, overrides: Partial<ApplyContext> = {}): ApplyContext {
  return {
    homeDir: tmp,
    cwd: tmp,
    adapterDir: join(tmp, '.config', 'adaption-adapter'),
    apiKey: 'pt_live_test_key',
    baseUrl: DEFAULT_BASE_URL,
    models: [HOSTED_MODEL, FAST_MODEL, STACK_MODEL],
    defaultModel: HOSTED_MODEL,
    dryRun: false,
    ...overrides,
  };
}

function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.includes('.adaption-backup-'));
}

// openclaw
test('openclaw remove clears adaption primary model and preserves user primary', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-openclaw-rm-'));
  try {
    const ctx = makeCtx(tmp);
    const configPath = join(tmp, '.openclaw', 'openclaw.json');

    await openclawAdapter.apply(ctx);
    const afterApply = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(afterApply.agents.defaults.model.primary, 'adaption/glm-5.2');

    const rmRes = await openclawAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rmRes.filesModified, [configPath]);
    const afterRemove = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(afterRemove.models?.providers?.adaption, undefined);
    assert.equal(afterRemove.agents?.defaults?.model?.primary, undefined);

    // Preserve non-adaption primary on apply and remove
    writeFileSync(
      configPath,
      JSON.stringify({ agents: { defaults: { model: { primary: 'openai/gpt-4o' } } } }, null, 2) + '\n',
    );
    await openclawAdapter.apply(ctx);
    await openclawAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    const preserved = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(preserved.agents.defaults.model.primary, 'openai/gpt-4o');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('openclaw apply never points primary at a filtered-out stack model', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-openclaw-stack-'));
  try {
    const configPath = join(tmp, '.openclaw', 'openclaw.json');

    // Default model is a stack, but a hosted model is also selected
    await openclawAdapter.apply(
      makeCtx(tmp, {
        models: [HOSTED_MODEL, STACK_MODEL],
        defaultModel: STACK_MODEL,
      }),
    );
    const mixed = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(
      mixed.models.providers.adaption.models.map((m: { id: string }) => m.id),
      ['glm-5.2'],
    );
    assert.equal(mixed.agents.defaults.model.primary, 'adaption/glm-5.2');

    // Sync with ONLY stack models: primary must not point at an unwritten model
    await openclawAdapter.apply(
      makeCtx(tmp, {
        models: [STACK_MODEL],
        defaultModel: STACK_MODEL,
      }),
    );
    const stacksOnly = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(stacksOnly.models.providers.adaption.models, []);
    assert.equal(stacksOnly.agents?.defaults?.model?.primary, undefined);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// hermes
test('hermes remove removes base_url and default model only when still ours', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-hermes-rm-'));
  try {
    const ctx = makeCtx(tmp);
    const configPath = join(tmp, '.hermes', 'config.yaml');

    // Standard apply -> remove clears provider, base_url, default, and providers.adaption
    await hermesAdapter.apply(ctx);
    const rm1 = await hermesAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rm1.filesModified, [configPath]);
    const parsed1 = parseYaml(readFileSync(configPath, 'utf8')) as {
      model?: { provider?: string; default?: string; base_url?: string; providers?: Record<string, unknown> };
    };
    assert.equal(parsed1.model?.providers?.adaption, undefined);
    assert.notEqual(parsed1.model?.provider, 'adaption');
    assert.equal(parsed1.model?.base_url, undefined);
    assert.equal(parsed1.model?.default, undefined);

    // User switched provider away from adaption: leave provider, base_url, and default untouched
    await hermesAdapter.apply(ctx);
    writeFileSync(
      configPath,
      [
        'model:',
        '  provider: openrouter',
        '  default: glm-5.2',
        '  base_url: https://openrouter.ai/api/v1',
        '  providers:',
        '    adaption:',
        `      base_url: ${DEFAULT_BASE_URL}`,
        '      api_mode: codex_responses',
        '      key_env: ADAPTION_API_KEY',
        '      model: glm-5.2',
        '',
      ].join('\n'),
    );
    await hermesAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    const parsed2 = parseYaml(readFileSync(configPath, 'utf8')) as {
      model?: { provider?: string; default?: string; base_url?: string; providers?: Record<string, unknown> };
    };
    assert.equal(parsed2.model?.providers?.adaption, undefined);
    assert.equal(parsed2.model?.provider, 'openrouter');
    assert.equal(parsed2.model?.default, 'glm-5.2');
    assert.equal(parsed2.model?.base_url, 'https://openrouter.ai/api/v1');

    // User kept provider: adaption but customized default model: remove our base_url, keep their default
    writeFileSync(
      configPath,
      [
        'model:',
        '  provider: adaption',
        '  default: my-custom-model',
        `  base_url: ${DEFAULT_BASE_URL}`,
        '  providers:',
        '    adaption:',
        `      base_url: ${DEFAULT_BASE_URL}`,
        '      api_mode: codex_responses',
        '      key_env: ADAPTION_API_KEY',
        '      model: glm-5.2',
        '',
      ].join('\n'),
    );
    await hermesAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    const parsed3 = parseYaml(readFileSync(configPath, 'utf8')) as {
      model?: { provider?: string; default?: string; base_url?: string; providers?: Record<string, unknown> };
    };
    assert.equal(parsed3.model?.providers?.adaption, undefined);
    assert.notEqual(parsed3.model?.provider, 'adaption');
    assert.equal(parsed3.model?.base_url, undefined);
    assert.equal(parsed3.model?.default, 'my-custom-model');

    // User kept provider: adaption but customized base_url: remove our default, keep their base_url
    writeFileSync(
      configPath,
      [
        'model:',
        '  provider: adaption',
        '  default: glm-5.2',
        '  base_url: https://custom-proxy.example/v1',
        '  providers:',
        '    adaption:',
        `      base_url: ${DEFAULT_BASE_URL}`,
        '      api_mode: codex_responses',
        '      key_env: ADAPTION_API_KEY',
        '      model: glm-5.2',
        '',
      ].join('\n'),
    );
    await hermesAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    const parsed4 = parseYaml(readFileSync(configPath, 'utf8')) as {
      model?: { provider?: string; default?: string; base_url?: string; providers?: Record<string, unknown> };
    };
    assert.equal(parsed4.model?.providers?.adaption, undefined);
    assert.notEqual(parsed4.model?.provider, 'adaption');
    assert.equal(parsed4.model?.default, undefined);
    assert.equal(parsed4.model?.base_url, 'https://custom-proxy.example/v1');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// aider
test('aider remove deletes wrapper and leaves metadata alone when no added models are recorded', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-aider-rm-'));
  try {
    const ctx = makeCtx(tmp);
    const metadataPath = join(tmp, '.aider.model.metadata.json');
    writeFileSync(
      metadataPath,
      JSON.stringify({ 'openai/user-local': { litellm_provider: 'openai', mode: 'chat' } }, null, 2) + '\n',
    );

    await aiderAdapter.apply(ctx);
    const rmRes = await aiderAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });

    assert.equal(existsSync(join(ctx.adapterDir, 'bin', 'aider-adaption')), false);
    assert.deepEqual(rmRes.filesRemoved, [join(ctx.adapterDir, 'bin', 'aider-adaption')]);
    assert.deepEqual(rmRes.filesModified, []);

    // User entry must remain intact
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
    assert.ok(metadata['openai/user-local']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// cursor
test('cursor remove reports only what changed and does not claim Cleared on no-op', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-cursor-rm-'));
  try {
    const ctx = makeCtx(tmp);
    const dbPath = resolveCursorStateDbPath(tmp);
    mkdirSync(dirname(dbPath), { recursive: true });
    const { DatabaseSync } = await import('node:sqlite');
    const appUserKey =
      'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser';

    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      appUserKey,
      JSON.stringify({ aiSettings: { userAddedModels: ['existing-model'], modelOverrideEnabled: [] } }),
    );
    db.close();

    // Remove before apply: nothing changed, must not report Cleared or create backup
    const rmBefore = await cursorAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rmBefore.filesModified, []);
    assert.equal(
      rmBefore.notes.some((n) => /cleared/i.test(n)),
      false,
      `should not claim Cleared when nothing changed, got: ${JSON.stringify(rmBefore.notes)}`,
    );
    assert.equal(listBackups(dirname(dbPath)).length, 0);

    // Apply creates 1 backup; second identical apply creates no extra backup
    const apply1 = await cursorAdapter.apply(ctx);
    assert.equal(apply1.backupsCreated.length, 1);
    const apply2 = await cursorAdapter.apply(ctx);
    assert.equal(apply2.backupsCreated.length, 0);
    assert.equal(listBackups(dirname(dbPath)).length, 1);

    // Remove clears openAIBaseUrl and reports what changed
    const rmAfter = await cursorAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rmAfter.filesModified, [dbPath]);
    assert.ok(rmAfter.notes.some((n) => /base URL/i.test(n)));

    const dbCheck = new DatabaseSync(dbPath);
    const row = dbCheck.prepare('SELECT value FROM ItemTable WHERE key = ?').get(appUserKey) as { value: string };
    dbCheck.close();
    const afterUser = JSON.parse(row.value);
    assert.equal(afterUser.openAIBaseUrl, undefined);
    assert.equal(afterUser.useOpenAIKey, false);

    // Second remove is a no-op: must not claim Cleared or touch filesModified
    const rmSecond = await cursorAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rmSecond.filesModified, []);
    assert.equal(
      rmSecond.notes.some((n) => /cleared/i.test(n)),
      false,
      `second remove should not claim Cleared, got: ${JSON.stringify(rmSecond.notes)}`,
    );

    // User's own openAIBaseUrl must not be modified
    const dbUser = new DatabaseSync(dbPath);
    dbUser.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(
      JSON.stringify({ openAIBaseUrl: 'https://my-proxy.example/v1', useOpenAIKey: true }),
      appUserKey,
    );
    dbUser.close();

    const rmUserOwned = await cursorAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.deepEqual(rmUserOwned.filesModified, []);
    assert.equal(rmUserOwned.notes.some((n) => /cleared/i.test(n)), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// claude
test('claude wrapper blanks inherited ANTHROPIC_API_KEY while setting ANTHROPIC_AUTH_TOKEN', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-claude-env-'));
  try {
    const ctx = makeCtx(tmp);
    const res = await claudeAdapter.apply(ctx);
    const wrapperPath = res.wrapperPath!;
    const script = readFileSync(wrapperPath, 'utf8');
    assert.match(script, /export ANTHROPIC_API_KEY=''/);

    // Execute wrapper against a fake `claude` binary with an inherited ANTHROPIC_API_KEY
    const fakeBinDir = join(tmp, 'fake-bin');
    mkdirSync(fakeBinDir, { recursive: true });
    const fakeClaude = join(fakeBinDir, 'claude');
    writeFileSync(
      fakeClaude,
      '#!/usr/bin/env sh\nprintf "KEY=%s|TOKEN=%s\n" "$ANTHROPIC_API_KEY" "$ANTHROPIC_AUTH_TOKEN"\n',
    );
    chmodSync(fakeClaude, 0o755);

    const out = execFileSync(wrapperPath, [], {
      env: {
        PATH: `${fakeBinDir}:/usr/bin:/bin`,
        HOME: tmp,
        ADAPTION_ADAPTER_HOME: ctx.adapterDir,
        ADAPTION_API_KEY: 'pt_live_test_key',
        ANTHROPIC_API_KEY: 'sk-ant-should-not-leak',
      },
      encoding: 'utf8',
    });
    assert.equal(out.trim(), 'KEY=|TOKEN=pt_live_test_key');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// continue YAML comment preservation
test('continue apply and remove preserve YAML comments and user model entries', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-continue-comments-'));
  try {
    const ctx = makeCtx(tmp);
    const configPath = join(tmp, '.continue', 'config.yaml');
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(
      configPath,
      [
        '# Top-level user comment',
        'name: Local Config',
        'version: 1.0.0',
        'schema: v1',
        '# Models section comment',
        'models:',
        '  # My local Ollama model',
        '  - name: Local Llama',
        '    provider: ollama',
        '    model: llama3 # inline model comment',
        '# Trailing user comment',
        '',
      ].join('\n'),
    );

    await continueAdapter.apply(ctx);
    const afterApplyRaw = readFileSync(configPath, 'utf8');
    assert.match(afterApplyRaw, /# Top-level user comment/);
    assert.match(afterApplyRaw, /# Models section comment/);
    assert.match(afterApplyRaw, /# My local Ollama model/);
    assert.match(afterApplyRaw, /# inline model comment/);
    assert.match(afterApplyRaw, /# Trailing user comment/);
    const afterApply = parseYaml(afterApplyRaw) as { models: Array<{ name: string }> };
    assert.ok(afterApply.models.some((m) => m.name === 'Local Llama'));
    assert.ok(afterApply.models.some((m) => m.name === 'Adaption / GLM 5.2'));

    await continueAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    const afterRemoveRaw = readFileSync(configPath, 'utf8');
    assert.match(afterRemoveRaw, /# Top-level user comment/);
    assert.match(afterRemoveRaw, /# Models section comment/);
    assert.match(afterRemoveRaw, /# My local Ollama model/);
    assert.match(afterRemoveRaw, /# inline model comment/);
    assert.match(afterRemoveRaw, /# Trailing user comment/);
    const afterRemove = parseYaml(afterRemoveRaw) as { models: Array<{ name: string }> };
    assert.deepEqual(
      afterRemove.models.map((m) => m.name),
      ['Local Llama'],
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// backup policy and unchanged-write skipping for hermes, continue, codex
test('hermes, continue, and codex back up only once before our entry exists and skip unchanged writes', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-backup-policy-'));
  try {
    const ctx = makeCtx(tmp);
    const past = new Date(Date.now() - 60_000);

    // Seed pre-existing user files without Adaption entries
    const hermesPath = join(tmp, '.hermes', 'config.yaml');
    mkdirSync(dirname(hermesPath), { recursive: true });
    writeFileSync(hermesPath, '# user hermes\nmodel:\n  default: old\n');

    const continuePath = join(tmp, '.continue', 'config.yaml');
    mkdirSync(dirname(continuePath), { recursive: true });
    writeFileSync(continuePath, '# user continue\nname: My Config\nmodels:\n  - name: Local\n    model: llama3\n');

    const codexPath = join(tmp, '.codex', 'adaption.config.toml');
    mkdirSync(dirname(codexPath), { recursive: true });
    writeFileSync(codexPath, '# hand-written user profile\nmodel = "gpt-5"\n');

    const cases = [
      { adapter: hermesAdapter, path: hermesPath },
      { adapter: continueAdapter, path: continuePath },
      { adapter: codexAdapter, path: codexPath },
    ];

    for (const { adapter, path } of cases) {
      const dir = dirname(path);

      // 1. First apply on file without our entry -> exactly 1 backup
      const r1 = await adapter.apply(ctx);
      assert.equal(r1.backupsCreated.length, 1, `${adapter.id}: expected 1 backup on first apply`);
      assert.equal(listBackups(dir).length, 1, `${adapter.id}: expected 1 backup file on disk`);

      // Pin mtime in the past to verify unchanged sync skips writing
      utimesSync(path, past, past);
      const pinnedMtime = statSync(path).mtimeMs;

      // 2. Second apply with identical inputs -> 0 backups AND write skipped
      const r2 = await adapter.apply(ctx);
      assert.equal(r2.backupsCreated.length, 0, `${adapter.id}: expected 0 backups on identical sync`);
      assert.equal(listBackups(dir).length, 1, `${adapter.id}: expected still 1 backup file after identical sync`);
      assert.equal(
        statSync(path).mtimeMs,
        pinnedMtime,
        `${adapter.id}: expected file mtime unchanged when content is unchanged`,
      );

      // 3. Third apply with changed model -> file updates, still 0 new backups
      const r3 = await adapter.apply(makeCtx(tmp, { defaultModel: FAST_MODEL, models: [FAST_MODEL] }));
      assert.equal(r3.backupsCreated.length, 0, `${adapter.id}: expected 0 new backups on updated sync`);
      assert.equal(listBackups(dir).length, 1, `${adapter.id}: expected still 1 backup file after updated sync`);
      assert.notEqual(
        statSync(path).mtimeMs,
        pinnedMtime,
        `${adapter.id}: expected file mtime updated when content changed`,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
