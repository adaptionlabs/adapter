import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { parse as parseJsonc } from 'jsonc-parser';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_BASE_URL, toModelInfo } from '../src/catalog.js';
import { BUILTIN_CLIENTS } from '../src/clients/index.js';
import { resolveCursorStateDbPath } from '../src/clients/cursor.js';
import {
  discoverPiRoamInstances,
  piRoamAdapter,
  resolvePiRoamConfigRoot,
  resolvePiRoamDataRoot,
} from '../src/clients/pi-roam.js';
import { createCustomClientAdapter } from '../src/clients/custom.js';
import type { ApplyContext } from '../src/types.js';

const MODELS = [
  toModelInfo({ id: 'glm-5.2', display_name: 'GLM 5.2' }),
  toModelInfo({ id: 'glm-5.3-flash', display_name: 'GLM 5.3 Flash' }),
  toModelInfo({ id: 'stack/support-bot', display_name: 'Support Bot' }),
];

function makeCtx(tmp: string): ApplyContext {
  return {
    homeDir: tmp,
    cwd: tmp,
    adapterDir: join(tmp, '.config', 'adaption-adapter'),
    apiKey: 'pt_live_test_key',
    baseUrl: DEFAULT_BASE_URL,
    models: MODELS,
    defaultModel: MODELS[0],
    dryRun: false,
  };
}

test('all 15 built-in clients apply and remove cleanly in isolated HOME', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-clients-'));
  try {
    const ctx = makeCtx(tmp);

    // Seed a real Cursor SQLite state.vscdb
    const cursorDbPath = resolveCursorStateDbPath(tmp);
    mkdirSync(dirname(cursorDbPath), { recursive: true });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(cursorDbPath);
    db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
      'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser',
      JSON.stringify({ aiSettings: { userAddedModels: ["existing-model"], modelOverrideEnabled: [] } }),
    );
    db.close();

    // Seed an OpenCode JSONC file with a comment to verify comment preservation
    const ocDir = join(tmp, '.config', 'opencode');
    mkdirSync(ocDir, { recursive: true });
    writeFileSync(
      join(ocDir, 'opencode.jsonc'),
      '{\n  // keep my comment\n  "agent": { "build": { "temperature": 0.6 } }\n}\n',
    );

    // Seed a Hermes config.yaml with a comment
    mkdirSync(join(tmp, '.hermes'), { recursive: true });
    writeFileSync(join(tmp, '.hermes', 'config.yaml'), '# hermes user comment\nmodel:\n  default: old\n');

    for (const client of BUILTIN_CLIENTS) {
      const res = await client.apply({
        ...ctx,
        aliasName: client.supportsAlias ? client.defaultAlias : undefined,
      });
      assert.equal(res.clientId, client.id);
      assert.ok(res.filesWritten.length > 0, `expected filesWritten for ${client.id}`);
    }

    // Verify Pi config
    const piJson = JSON.parse(readFileSync(join(tmp, '.pi', 'agent', 'models.json'), 'utf8'));
    assert.equal(piJson.providers.adaption.api, 'openai-responses');
    assert.equal(piJson.providers.adaption.models[0].samplingParams.temperature, 0.6);

    // Verify Pi Roam config (no top-level $schema, strict permissions, Adaption display key)
    const piRoamPath = join(resolvePiRoamConfigRoot(tmp), 'default', 'models.json');
    const piRoamJson = JSON.parse(readFileSync(piRoamPath, 'utf8'));
    assert.equal(piRoamJson.$schema, undefined);
    assert.equal(piRoamJson.providers.Adaption.api, 'openai-responses');
    assert.equal(piRoamJson.providers.Adaption.apiKey, '$ADAPTION_API_KEY');
    assert.equal(piRoamJson.providers.Adaption.models.length, 3);
    assert.equal(piRoamJson.providers.Adaption.models[0].samplingParams.temperature, 0.6);
    if (process.platform !== 'win32') {
      assert.equal(statSync(piRoamPath).mode & 0o077, 0);
    }

    // Verify OpenCode kept comment and added provider
    const ocRaw = readFileSync(join(ocDir, 'opencode.jsonc'), 'utf8');
    assert.match(ocRaw, /keep my comment/);
    const ocData = parseJsonc(ocRaw) as { providers: { adaption: { package: string } }; model: string };
    assert.equal(ocData.providers.adaption.package, '@opencode/ai/providers/openai-compatible/responses');
    assert.equal(ocData.model, 'adaption/glm-5.2');

    // Verify Claude wrapper
    const claudeWrapper = readFileSync(join(ctx.adapterDir, 'bin', 'claude-adaption'), 'utf8');
    assert.match(claudeWrapper, /ANTHROPIC_BASE_URL='https:\/\/api\.prod\.adaptionlabs\.ai\/api'/);
    assert.match(claudeWrapper, /export ANTHROPIC_AUTH_TOKEN=/);
    assert.match(claudeWrapper, /ANTHROPIC_DEFAULT_HAIKU_MODEL='glm-5\.3-flash'/);

    // Verify Codex profile
    const codexToml = readFileSync(join(tmp, '.codex', 'adaption.config.toml'), 'utf8');
    assert.match(codexToml, /web_search = "disabled"/);
    assert.match(codexToml, /wire_api = "responses"/);

    // Verify Cursor SQLite update
    const db2 = new DatabaseSync(cursorDbPath);
    const row = db2.prepare("SELECT value FROM ItemTable WHERE key = ?").get(
      'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser',
    ) as { value: string };
    db2.close();
    const appUser = JSON.parse(row.value);
    assert.equal(appUser.openAIBaseUrl, DEFAULT_BASE_URL);
    assert.equal(appUser.useOpenAIKey, true);
    assert.ok(appUser.aiSettings.userAddedModels.includes("existing-model"));
    assert.ok(appUser.aiSettings.userAddedModels.includes("glm-5.2"));

    // Verify OpenClaw has NO `name` key on provider block
    const openclaw = JSON.parse(readFileSync(join(tmp, '.openclaw', 'openclaw.json'), 'utf8'));
    assert.equal(openclaw.models.providers.adaption.name, undefined);
    assert.equal(openclaw.models.providers.adaption.api, 'openai-completions');

    // Verify Kilo uses `provider` (singular) and added stacks provider
    const kilo = parseJsonc(readFileSync(join(tmp, '.config', 'kilo', 'kilo.jsonc'), 'utf8')) as any;
    assert.ok(kilo.provider["adaption-stacks"].models["stack/support-bot"]);

    // Verify Hermes preserved comment
    const hermesRaw = readFileSync(join(tmp, '.hermes', 'config.yaml'), 'utf8');
    assert.match(hermesRaw, /hermes user comment/);
    const hermesYaml = parseYaml(hermesRaw) as any;
    assert.equal(hermesYaml.model.providers.adaption.api_mode, 'codex_responses');

    // Verify T3 Code dedicated provider instance
    const t3Settings = JSON.parse(readFileSync(join(tmp, '.t3', 'userdata', 'settings.json'), 'utf8'));
    assert.equal(t3Settings.providerInstances.adaption.driver, 'claudeAgent');
    assert.equal(t3Settings.providerInstances.adaption.displayName, 'Adaption');
    assert.equal(t3Settings.providerInstances.adaption.config.homePath, '~/.claude-adaption');
    assert.equal(t3Settings.providerInstances.adaption.config.customModels.length, 3);
    assert.ok(
      t3Settings.providerInstances.adaption.environment.some(
        (e: { name: string; value: string; sensitive: boolean }) =>
          e.name === 'ANTHROPIC_AUTH_TOKEN' && e.value === 'pt_live_test_key' && e.sensitive === true,
      ),
    );

    // Verify Continue, Zed, Cline, Aider, Goose
    assert.ok(existsSync(join(tmp, '.continue', 'config.yaml')));
    assert.ok(existsSync(join(tmp, '.config', 'zed', 'settings.json')));
    const zedModels = JSON.parse(readFileSync(join(tmp, '.config', 'zed', 'settings.json'), 'utf8'))
      .language_models.openai_compatible.Adaption.available_models;
    for (const model of ctx.models) {
      const written = zedModels.find((m: { name: string }) => m.name === model.id);
      assert.deepEqual(
        written.capabilities,
        { tools: true, images: model.vision, parallel_tool_calls: false, prompt_cache_key: false },
        model.id,
      );
    }
    assert.ok(existsSync(join(tmp, '.cline', 'data', 'settings', 'providers.json')));
    assert.ok(existsSync(join(tmp, '.aider.model.metadata.json')));
    assert.ok(existsSync(join(ctx.adapterDir, 'bin', 'goose-adaption')));

    // Verify remove works for all 15 clients
    for (const client of BUILTIN_CLIENTS) {
      await client.remove({
        homeDir: tmp,
        cwd: tmp,
        adapterDir: ctx.adapterDir,
        dryRun: false,
      });
    }
    assert.equal(existsSync(join(ctx.adapterDir, 'bin', 'claude-adaption')), false);
    assert.equal(existsSync(join(tmp, '.codex', 'adaption.config.toml')), false);
    const t3After = JSON.parse(readFileSync(join(tmp, '.t3', 'userdata', 'settings.json'), 'utf8'));
    assert.equal(t3After.providerInstances.adaption, undefined);
    const piRoamAfter = JSON.parse(readFileSync(piRoamPath, 'utf8'));
    assert.equal(piRoamAfter.providers.Adaption, undefined);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('pi-roam discovers multiple Pi instances, ignores dotfolders, and preserves JSONC comments', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-pi-roam-'));
  try {
    const dataRoot = resolvePiRoamDataRoot(tmp);
    const configRoot = resolvePiRoamConfigRoot(tmp);
    mkdirSync(join(dataRoot, 'default'), { recursive: true });
    mkdirSync(join(dataRoot, 'work'), { recursive: true });
    mkdirSync(join(dataRoot, '.default.secrets-key-abc123'), { recursive: true });

    const instances = discoverPiRoamInstances(tmp);
    assert.deepEqual(instances, ['default', 'work']);

    mkdirSync(join(configRoot, 'default'), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(configRoot, 'default', 'models.json'),
      '{\n  // keep my roam comment\n  "providers": {\n    "ollama": { "baseUrl": "http://localhost:11434/v1", "api": "openai-completions", "models": [{ "id": "llama3" }] }\n  }\n}\n',
    );

    const ctx = makeCtx(tmp);
    const res = await piRoamAdapter.apply(ctx);
    assert.equal(res.filesWritten.length, 2);

    const defaultRaw = readFileSync(join(configRoot, 'default', 'models.json'), 'utf8');
    assert.match(defaultRaw, /keep my roam comment/);
    const defaultParsed = parseJsonc(defaultRaw) as any;
    assert.ok(defaultParsed.providers.ollama);
    assert.equal(defaultParsed.providers.Adaption.api, 'openai-responses');

    const workParsed = JSON.parse(readFileSync(join(configRoot, 'work', 'models.json'), 'utf8'));
    assert.equal(workParsed.providers.Adaption.models.length, 3);

    const rmRes = await piRoamAdapter.remove({
      homeDir: tmp,
      cwd: tmp,
      adapterDir: ctx.adapterDir,
      dryRun: false,
    });
    assert.equal(rmRes.filesModified.length, 2);
    const defaultAfter = parseJsonc(readFileSync(join(configRoot, 'default', 'models.json'), 'utf8')) as any;
    assert.ok(defaultAfter.providers.ollama);
    assert.equal(defaultAfter.providers.Adaption, undefined);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('custom env-wrapper and json-config clients apply and remove cleanly', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-custom-'));
  try {
    const ctx = makeCtx(tmp);
    const envClient = createCustomClientAdapter({
      id: 'my-agent',
      name: 'My Agent',
      type: 'env-wrapper',
      binary: 'my-agent',
      defaultAlias: 'my-agent-adaption',
      env: {
        MY_API_KEY: '{{apiKey}}',
        MY_BASE: '{{baseUrl}}',
        MY_MODEL: '{{defaultModel}}',
      },
    });
    const envRes = await envClient.apply({ ...ctx, aliasName: "my-agent" });
    const wrapperBody = readFileSync(envRes.wrapperPath!, 'utf8');
    assert.match(wrapperBody, /export MY_API_KEY=/);
    assert.match(wrapperBody, /MY_MODEL='glm-5\.2'/);

    const jsonClient = createCustomClientAdapter({
      id: 'future-ide',
      name: 'Future IDE',
      type: 'json-config',
      configPath: '~/.config/future-ide/config.json',
      mergeKey: 'providers.adaption',
      template: {
        baseUrl: '{{baseUrl}}',
        models: '{{modelsArray}}',
      },
    });
    await jsonClient.apply(ctx);
    const parsed = JSON.parse(readFileSync(join(tmp, '.config', 'future-ide', 'config.json'), 'utf8'));
    assert.equal(parsed.providers.adaption.baseUrl, DEFAULT_BASE_URL);
    assert.equal(parsed.providers.adaption.models.length, 3);

    await jsonClient.remove({ homeDir: tmp, cwd: tmp, adapterDir: ctx.adapterDir, dryRun: false });
    const after = JSON.parse(readFileSync(join(tmp, '.config', 'future-ide', 'config.json'), 'utf8'));
    assert.equal(after.providers.adaption, undefined);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
