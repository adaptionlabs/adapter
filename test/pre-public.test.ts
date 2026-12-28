import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { resolveCursorStateDbPath } from '../src/clients/cursor.js';

const CLI = resolve(import.meta.dirname, '..', 'dist', 'cli.js');
const APP_USER_KEY =
  'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser';

function run(home: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: home,
      SHELL: '/bin/zsh',
      ADAPTION_ADAPTER_HOME: join(home, '.config', 'adaption-adapter'),
      NO_COLOR: '1',
      ...env,
    },
  });
}
const setup = (home: string, clients: string) =>
  run(home, ['setup', '-k', 'pt_live_test', '--offline', '-y', '--json', '-m', 'glm-5.2,glm-5.3-flash', '-c', clients]);

function withHome(fn: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), 'adapter-pre-public-'));
  try {
    fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('aider and cursor remove only the models the adapter added, even after sync', () =>
  withHome((home) => {
    const meta = join(home, '.aider.model.metadata.json');
    writeFileSync(meta, JSON.stringify({ 'openai/mine': { mode: 'chat' }, 'openai/glm-5.2': { mode: 'chat' } }));
    const dbPath = resolveCursorStateDbPath(home);
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO ItemTable VALUES (?, ?)').run(
      APP_USER_KEY,
      JSON.stringify({ aiSettings: { userAddedModels: ['mine', 'glm-5.2'], modelOverrideEnabled: ['mine'] } }),
    );
    db.close();

    assert.equal(setup(home, 'aider,cursor').status, 0);
    assert.equal(run(home, ['sync', '--offline', '--json']).status, 0);
    assert.equal(run(home, ['remove', '--all', '--json']).status, 0);

    assert.deepEqual(Object.keys(JSON.parse(readFileSync(meta, 'utf8'))), ['openai/mine', 'openai/glm-5.2']);
    const after = new DatabaseSync(dbPath);
    const row = after.prepare('SELECT value FROM ItemTable WHERE key = ?').get(APP_USER_KEY) as { value: string };
    after.close();
    const appUser = JSON.parse(row.value);
    assert.deepEqual(appUser.aiSettings.userAddedModels, ['mine', 'glm-5.2']);
    assert.equal(appUser.openAIBaseUrl, undefined);
  }));

test('sync honours ADAPTION_API_BASE', () =>
  withHome((home) => {
    setup(home, 'pi');
    run(home, ['sync', '--offline', '--json'], { ADAPTION_API_BASE: 'https://example.com/v1/' });
    const pi = JSON.parse(readFileSync(join(home, '.pi', 'agent', 'models.json'), 'utf8'));
    assert.equal(pi.providers.adaption.baseUrl, 'https://example.com/v1');
  }));

test('a failed removal keeps that client in state, removes the rest, and exits non-zero', () =>
  withHome((home) => {
    setup(home, 'openclaw,claude');
    writeFileSync(join(home, '.openclaw', 'openclaw.json'), '{bad');
    const res = run(home, ['remove', '--all', '--json']);
    assert.equal(res.status, 1);
    assert.equal(JSON.parse(res.stdout).failures[0].clientId, 'openclaw');
    const status = JSON.parse(run(home, ['status', '--json']).stdout);
    assert.deepEqual(Object.keys(status.configuredClients), ['openclaw']);
    assert.equal(existsSync(join(home, '.config', 'adaption-adapter', 'bin', 'claude-adaption')), false);
  }));
