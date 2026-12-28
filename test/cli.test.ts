import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveCursorStateDbPath } from '../src/clients/cursor.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const CLI_BIN = resolve(import.meta.dirname, '..', 'dist', 'cli.js');

function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-9;]*m/g, '');
}

function runCli(args: string[], home: string) {
  return execFileSync(process.execPath, [CLI_BIN, ...args], {
    env: {
      ...process.env,
      HOME: home,
      SHELL: '/bin/zsh',
      ADAPTION_ADAPTER_HOME: join(home, '.config', 'adaption-adapter'),
      ADAPTION_API_KEY: '',
      NO_COLOR: '1',
    },
    encoding: 'utf8',
  });
}

test('built CLI end-to-end: setup -> status -> alias -> add -> sync -> remove', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-cli-e2e-'));
  try {
    const help = stripAnsi(runCli(['--help'], tmp));
    assert.match(help, /adaption · adapter/);
    assert.match(help, /adapter \[command\] \[options\]/);

    const setupOut = JSON.parse(
      runCli(
        [
          'setup',
          '--api-key', 'pt_live_e2e_key',
          '--client', 'claude,pi',
          '--model', 'glm-5.2,glm-5.3-flash',
          '--default-model', 'glm-5.2',
          '--alias', 'claude=claude',
          '--offline',
          '--yes',
          '--json',
        ],
        tmp,
      ),
    );
    assert.equal(setupOut.results.length, 2);
    assert.ok(existsSync(join(tmp, '.pi', 'agent', 'models.json')));
    assert.ok(existsSync(join(tmp, '.zshrc')));
    assert.match(readFileSync(join(tmp, '.config', 'adaption-adapter', 'shell.sh'), 'utf8'), /alias claude=/);

    const status = JSON.parse(runCli(['status', '--json'], tmp));
    assert.equal(status.apiKeyConfigured, true);
    assert.equal(status.defaultModel, 'glm-5.2');
    assert.equal(status.configuredClients.claude.aliasName, 'claude');

    // Re-alias claude to claude-adaption
    const aliasOut = JSON.parse(runCli(['alias', 'claude', 'claude-adaption', '--json'], tmp));
    assert.equal(aliasOut.aliasName, 'claude-adaption');
    assert.match(readFileSync(join(tmp, '.config', 'adaption-adapter', 'shell.sh'), 'utf8'), /alias claude-adaption=/);

    // Seed a real Cursor state.vscdb to verify bundled dist/cli.js loads node:sqlite cleanly
    const cursorDb = resolveCursorStateDbPath(tmp);
    mkdirSync(dirname(cursorDb), { recursive: true });
    const sqliteSpec = ['node', 'sqlite'].join(':');
    const { DatabaseSync } = (await import(sqliteSpec)) as typeof import('node:sqlite');
    const db = new DatabaseSync(cursorDb);
    db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
    db.close();

    // Add opencode + cursor (via grok-build alias) using saved key + models
    const addOut = JSON.parse(runCli(['add', 'opencode', 'grok-build', '--offline', '--yes', '--json'], tmp));
    assert.equal(addOut.results.length, 2);
    assert.equal(addOut.results[0].clientId, 'opencode');
    assert.equal(addOut.results[1].clientId, 'cursor');

    // Sync all 4 clients
    const syncOut = JSON.parse(runCli(['sync', '--offline', '--json'], tmp));
    assert.equal(syncOut.results.length, 4);

    // Remove all + clean shell rc + key
    const rmOut = JSON.parse(runCli(['remove', '--all', '--remove-key', '--json'], tmp));
    assert.equal(rmOut.results.length, 4);
    assert.equal(existsSync(join(tmp, '.config', 'adaption-adapter', 'api-key')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
