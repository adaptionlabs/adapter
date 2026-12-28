import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { toModelInfo } from '../src/catalog.js';
import { applyClientsAndPersist } from '../src/commands/shared.js';
import { ensureShellRcSourced, removeShellRcBlock } from '../src/shell.js';
import { defaultState, readCustomClients, readState, writeCustomClients } from '../src/state.js';
import type { ClientAdapter } from '../src/types.js';

const CLI_BIN = resolve(import.meta.dirname, '..', 'dist', 'cli.js');

function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-9;]*m/g, '');
}

function makeTempHome(prefix: string): { home: string; adapterDir: string } {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const adapterDir = join(home, '.config', 'adaption-adapter');
  return { home, adapterDir };
}

function runCli(args: string[], home: string) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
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

// 1. Unknown commands & stray positionals
test('unknown command fails non-zero and lists valid commands instead of running setup', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-unknown-');
  try {
    const res = runCli(['uninstall', '--yes'], home);
    assert.notEqual(res.status, 0);
    const err = stripAnsi(res.stderr);
    assert.match(err, /uninstall/i);
    for (const cmd of ['setup', 'add', 'sync', 'alias', 'client', 'status', 'remove']) {
      assert.match(err, new RegExp(`\\b${cmd}\\b`));
    }
    assert.equal(existsSync(join(adapterDir, 'state.json')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('no command (only options) still runs setup, while stray positionals on no-arg commands fail', () => {
  const { home } = makeTempHome('adapter-cmd-pos-');
  try {
    const ok = runCli(
      [
        '--api-key', 'pt_live_test_key',
        '--client', 'pi',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(ok.status, 0, ok.stderr);
    const parsed = JSON.parse(ok.stdout);
    assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].clientId, 'pi');

    for (const argv of [
      ['setup', 'extra'],
      ['sync', 'extra'],
      ['status', 'extra'],
      ['alias', 'claude', 'one', 'extra'],
      ['client', 'list', 'extra'],
      ['client', 'remove', 'foo', 'extra'],
    ]) {
      const bad = runCli(argv, home);
      assert.notEqual(bad.status, 0, `Expected non-zero exit for: ${argv.join(' ')}`);
      assert.match(stripAnsi(bad.stderr), /extra/i);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 2. remove normalizes client IDs and rejects unknown client IDs
test('remove normalizes client id aliases (e.g. t3 -> t3code) so sync does not re-add it', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-rm-alias-');
  try {
    const setup = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 't3code,pi',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(setup.status, 0, setup.stderr);
    assert.ok(readState(adapterDir).clients.t3code);

    const rm = runCli(['remove', 't3', '--json'], home);
    assert.equal(rm.status, 0, rm.stderr);
    const stateAfter = readState(adapterDir);
    assert.equal(stateAfter.clients.t3code, undefined);
    assert.ok(stateAfter.clients.pi);

    const sync = runCli(['sync', '--offline', '--no-shell', '--json'], home);
    assert.equal(sync.status, 0, sync.stderr);
    const syncOut = JSON.parse(sync.stdout);
    assert.deepEqual(
      syncOut.results.map((r: { clientId: string }) => r.clientId),
      ['pi'],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('remove rejects unknown client id before changing anything', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-rm-unknown-');
  try {
    const setup = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'pi',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(setup.status, 0, setup.stderr);

    const piModelsPath = join(home, '.pi', 'agent', 'models.json');
    const beforeModels = readFileSync(piModelsPath, 'utf8');

    const bad = runCli(['remove', 'pi', 'nonexistent-client'], home);
    assert.notEqual(bad.status, 0);
    assert.match(stripAnsi(bad.stderr), /nonexistent-client/i);

    // Nothing was changed
    assert.ok(readState(adapterDir).clients.pi);
    assert.equal(readFileSync(piModelsPath, 'utf8'), beforeModels);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 3. --alias validation
test('--alias rejects shell injection and unknown client ids before writing anything', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-alias-val-');
  try {
    const injected = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude',
        '--model', 'glm-5.2',
        '--alias', 'claude=x;touch pwned',
        '--offline',
        '--yes',
        '--no-shell',
      ],
      home,
    );
    assert.notEqual(injected.status, 0);
    assert.equal(existsSync(join(adapterDir, 'shell.sh')), false);
    assert.equal(existsSync(join(adapterDir, 'state.json')), false);
    assert.equal(existsSync(join(adapterDir, 'api-key')), false);

    const unknown = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude',
        '--model', 'glm-5.2',
        '--alias', 'bogus=goodname',
        '--offline',
        '--yes',
        '--no-shell',
      ],
      home,
    );
    assert.notEqual(unknown.status, 0);
    assert.match(stripAnsi(unknown.stderr), /bogus/i);
    assert.equal(existsSync(join(adapterDir, 'shell.sh')), false);
    assert.equal(existsSync(join(adapterDir, 'state.json')), false);
    assert.equal(existsSync(join(adapterDir, 'api-key')), false);

    // 'none' and empty still mean no alias
    const noneRes = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude',
        '--model', 'glm-5.2',
        '--alias', 'claude=none',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(noneRes.status, 0, noneRes.stderr);
    assert.equal(readState(adapterDir).clients.claude.aliasName, undefined);
    assert.doesNotMatch(readFileSync(join(adapterDir, 'shell.sh'), 'utf8'), /^alias /m);

    const emptyRes = runCli(
      [
        'sync',
        '--alias', 'claude=',
        '--offline',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(emptyRes.status, 0, emptyRes.stderr);
    assert.equal(readState(adapterDir).clients.claude.aliasName, undefined);
    assert.doesNotMatch(readFileSync(join(adapterDir, 'shell.sh'), 'utf8'), /^alias /m);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 4. Partial failure saves applied clients, reports failed client, exits non-zero, keeps --json valid
test('partial client apply failure saves applied clients in state, reports failure, exits non-zero, and keeps --json valid', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-partial-');
  try {
    // Cause piAdapter.apply to throw EISDIR by creating a directory at models.json
    mkdirSync(join(home, '.pi', 'agent', 'models.json'), { recursive: true });

    const jsonRes = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude,pi',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.notEqual(jsonRes.status, 0);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].clientId, 'claude');
    assert.equal(parsed.failures.length, 1);
    assert.equal(parsed.failures[0].clientId, 'pi');
    assert.ok(parsed.failures[0].error.length > 0);

    const state = readState(adapterDir);
    assert.ok(state.clients.claude, 'applied client claude must be persisted in state');
    assert.equal(state.clients.pi, undefined, 'failed client pi must not be in state');

    // Non-json mode also reports failed client clearly and exits non-zero
    const textRes = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude,pi',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
      ],
      home,
    );
    assert.notEqual(textRes.status, 0);
    const combined = stripAnsi(`${textRes.stdout}\n${textRes.stderr}`);
    assert.match(combined, /\bpi\b/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('applyClientsAndPersist saves succeeded clients when a later adapter throws', async () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-partial-unit-');
  try {
    const model = toModelInfo({ id: 'glm-5.2' });
    const goodClient: ClientAdapter = {
      id: 'good',
      name: 'Good',
      description: 'good',
      mechanism: 'config',
      supportsAlias: false,
      detect: () => ({ installed: true }),
      async apply() {
        return {
          clientId: 'good',
          filesWritten: [join(home, 'good.json')],
          backupsCreated: [],
          notes: [],
        };
      },
      async remove() {
        return { clientId: 'good', filesModified: [], filesRemoved: [], notes: [] };
      },
    };
    const badClient: ClientAdapter = {
      id: 'bad',
      name: 'Bad',
      description: 'bad',
      mechanism: 'config',
      supportsAlias: false,
      detect: () => ({ installed: true }),
      async apply() {
        throw new Error('simulated write error');
      },
      async remove() {
        return { clientId: 'bad', filesModified: [], filesRemoved: [], notes: [] };
      },
    };

    const state = defaultState();
    const out = await applyClientsAndPersist({
      homeDir: home,
      cwd: home,
      adapterDir,
      state,
      apiKey: 'pt_live_test_key',
      baseUrl: state.baseUrl,
      includeStacks: false,
      models: [model],
      defaultModel: model,
      clients: [goodClient, badClient],
      aliasMap: {},
      opts: {
        clients: ['good', 'bad'],
        models: ['glm-5.2'],
        aliases: {},
        offline: true,
        yes: true,
        dryRun: false,
        json: true,
        noShell: true,
      },
    });

    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].clientId, 'good');
    assert.equal(out.failures.length, 1);
    assert.equal(out.failures[0].clientId, 'bad');
    assert.match(out.failures[0].error, /simulated write error/);

    const saved = readState(adapterDir);
    assert.ok(saved.clients.good);
    assert.equal(saved.clients.bad, undefined);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 5. add --default-model X honoured when saved models are reused
test('add --default-model X honours X when saved models are reused', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-add-default-');
  try {
    const setup = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'pi',
        '--model', 'glm-5.2,glm-5.3-flash',
        '--default-model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(setup.status, 0, setup.stderr);
    assert.equal(readState(adapterDir).defaultModel, 'glm-5.2');

    // Reuse saved models, override default model to glm-5.3-flash
    const add1 = runCli(
      [
        'add', 'claude',
        '--default-model', 'glm-5.3-flash',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(add1.status, 0, add1.stderr);
    assert.equal(readState(adapterDir).defaultModel, 'glm-5.3-flash');
    const wrapper = readFileSync(join(adapterDir, 'bin', 'claude-adaption'), 'utf8');
    assert.match(wrapper, /ANTHROPIC_MODEL='glm-5\.3-flash'/);

    // Override default model to a model not previously in selectedModels
    const add2 = runCli(
      [
        'add', 'codex',
        '--default-model', 'qwen3.5-397b',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(add2.status, 0, add2.stderr);
    const state2 = readState(adapterDir);
    assert.equal(state2.defaultModel, 'qwen3.5-397b');
    assert.ok(state2.selectedModels.includes('qwen3.5-397b'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 6. Dry-run wording for add, sync, and alias
test('dry runs of add, sync, and alias use dry-run wording instead of success wording', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-dryrun-');
  try {
    const setup = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'claude',
        '--model', 'glm-5.2',
        '--alias', 'claude=claude',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(setup.status, 0, setup.stderr);

    const addDry = runCli(['add', 'pi', '--dry-run', '--offline', '--yes', '--no-shell'], home);
    assert.equal(addDry.status, 0, addDry.stderr);
    const addOut = stripAnsi(addDry.stdout);
    assert.match(addOut, /Dry run complete/i);
    assert.doesNotMatch(addOut, /Connected client\(s\)/);

    const syncDry = runCli(['sync', '--dry-run', '--offline', '--no-shell'], home);
    assert.equal(syncDry.status, 0, syncDry.stderr);
    const syncOut = stripAnsi(syncDry.stdout);
    assert.match(syncOut, /Dry run complete/i);
    assert.doesNotMatch(syncOut, /Synced \d+ client\(s\)/);

    const shellBefore = readFileSync(join(adapterDir, 'shell.sh'), 'utf8');
    const aliasDry = runCli(['alias', 'claude', 'claude-preview', '--dry-run'], home);
    assert.equal(aliasDry.status, 0, aliasDry.stderr);
    const aliasOut = stripAnsi(aliasDry.stdout);
    assert.match(aliasOut, /Dry run complete/i);
    assert.doesNotMatch(aliasOut, /Reload your shell/);
    assert.doesNotMatch(aliasOut, /\bAliased\b/);
    assert.equal(readFileSync(join(adapterDir, 'shell.sh'), 'utf8'), shellBefore);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 7. client remove refuses if client is still configured
test('client remove refuses to delete a custom client that is still configured', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-client-rm-');
  try {
    writeCustomClients(adapterDir, [
      {
        id: 'my-agent',
        name: 'My Agent',
        type: 'env-wrapper',
        binary: 'my-agent',
        defaultAlias: 'my-agent-adaption',
        env: { OPENAI_API_KEY: '{{apiKey}}', OPENAI_BASE_URL: '{{baseUrl}}' },
      },
    ]);

    const setup = runCli(
      [
        'setup',
        '--api-key', 'pt_live_test_key',
        '--client', 'my-agent',
        '--model', 'glm-5.2',
        '--offline',
        '--yes',
        '--no-shell',
        '--json',
      ],
      home,
    );
    assert.equal(setup.status, 0, setup.stderr);

    const refused = runCli(['client', 'remove', 'my-agent'], home);
    assert.notEqual(refused.status, 0);
    assert.match(stripAnsi(refused.stderr), /adapter remove my-agent/);
    assert.equal(readCustomClients(adapterDir).some((c) => c.id === 'my-agent'), true);

    // After disconnecting via `adapter remove my-agent`, `client remove` succeeds
    const rmClient = runCli(['remove', 'my-agent', '--json'], home);
    assert.equal(rmClient.status, 0, rmClient.stderr);

    const removedDef = runCli(['client', 'remove', 'my-agent', '--json'], home);
    assert.equal(removedDef.status, 0, removedDef.stderr);
    assert.equal(readCustomClients(adapterDir).some((c) => c.id === 'my-agent'), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 8. removeShellRcBlock preserves every other byte in rc file
test('removeShellRcBlock preserves blank lines and every other byte outside our block', () => {
  const { home, adapterDir } = makeTempHome('adapter-cmd-rc-');
  try {
    // Round-trip with leading blank lines and multiple consecutive blank lines
    const zshrc = join(home, '.zshrc');
    const original = '\n\n# top comment\n\n\n\nexport FOO=1\n\n\nexport BAR=2\n';
    writeFileSync(zshrc, original);

    const r1 = ensureShellRcSourced(zshrc, 'zsh', adapterDir);
    assert.equal(r1.modified, true);
    const removed1 = removeShellRcBlock(zshrc);
    assert.equal(removed1, true);
    assert.equal(readFileSync(zshrc, 'utf8'), original);

    // User lines both before and after our block, with multiple blank lines preserved
    ensureShellRcSourced(zshrc, 'zsh', adapterDir);
    const afterBlock = '\n\n\n# user footer\nexport BAZ=3\n\n\n';
    writeFileSync(zshrc, readFileSync(zshrc, 'utf8') + afterBlock);
    const removed2 = removeShellRcBlock(zshrc);
    assert.equal(removed2, true);
    assert.equal(readFileSync(zshrc, 'utf8'), original + afterBlock);

    // Block with no blank line separator before it should not glue adjacent lines
    const tightRc = join(home, '.bashrc');
    writeFileSync(
      tightRc,
      'export A=1\n# >>> adaption-adapter >>>\n[ -r "/tmp/x" ] && . "/tmp/x"\n# <<< adaption-adapter <<<\nexport B=2\n',
    );
    assert.equal(removeShellRcBlock(tightRc), true);
    assert.equal(readFileSync(tightRc, 'utf8'), 'export A=1\nexport B=2\n');

    // Empty file round-trip
    const emptyRc = join(home, '.emptyrc');
    writeFileSync(emptyRc, '');
    ensureShellRcSourced(emptyRc, 'zsh', adapterDir);
    assert.equal(removeShellRcBlock(emptyRc), true);
    assert.equal(readFileSync(emptyRc, 'utf8'), '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
