import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { DEFAULT_BASE_URL, toModelInfo } from '../src/catalog.js';
import { clineAdapter } from '../src/clients/cline.js';
import { createCustomClientAdapter } from '../src/clients/custom.js';
import { t3codeAdapter } from '../src/clients/t3code.js';
import {
  defaultState,
  getApiKeyPath,
  getCustomClientsPath,
  getStatePath,
  readCustomClients,
  readState,
  saveApiKey,
} from '../src/state.js';
import type { ApplyContext } from '../src/types.js';
import { atomicWriteFile, readJsoncFile, updateJsoncPath } from '../src/utils/fs.js';

const CLI_BIN = resolve(import.meta.dirname, '..', 'dist', 'cli.js');

const MODELS = [
  toModelInfo({ id: 'glm-5.2', display_name: 'GLM 5.2' }),
  toModelInfo({ id: 'glm-5.3-flash', display_name: 'GLM 5.3 Flash' }),
];

function makeCtx(tmp: string, apiKey: string, defaultModel = MODELS[0]): ApplyContext {
  return {
    homeDir: tmp,
    cwd: tmp,
    adapterDir: join(tmp, '.config', 'adaption-adapter'),
    apiKey,
    baseUrl: DEFAULT_BASE_URL,
    models: MODELS,
    defaultModel,
    dryRun: false,
  };
}

function collectFiles(root: string): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  walk(root);
  return out;
}

function runCli(args: string[], home: string): string {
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

// ---------------------------------------------------------------------------
// 1. atomicWriteFile permission preservation
// ---------------------------------------------------------------------------

test('atomicWriteFile preserves existing file mode when no explicit mode is given', { skip: process.platform === 'win32' }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-perm-'));
  try {
    const secretFile = join(tmp, 'secret.json');
    writeFileSync(secretFile, '{"a":1}\n', { mode: 0o600 });
    chmodSync(secretFile, 0o600);

    atomicWriteFile(secretFile, '{"a":2}\n');
    assert.equal(statSync(secretFile).mode & 0o777, 0o600);
    assert.equal(readFileSync(secretFile, 'utf8'), '{"a":2}\n');

    const groupFile = join(tmp, 'group.json');
    writeFileSync(groupFile, '{"b":1}\n', { mode: 0o640 });
    chmodSync(groupFile, 0o640);

    atomicWriteFile(groupFile, '{"b":2}\n');
    assert.equal(statSync(groupFile).mode & 0o777, 0o640);

    // Explicit tighter mode still applies
    const publicFile = join(tmp, 'public.json');
    writeFileSync(publicFile, '{"c":1}\n', { mode: 0o644 });
    chmodSync(publicFile, 0o644);

    atomicWriteFile(publicFile, '{"c":2}\n', { mode: 0o600 });
    assert.equal(statSync(publicFile).mode & 0o777, 0o600);

    // updateJsoncPath without explicit mode also preserves 0600
    updateJsoncPath(secretFile, ['b'], 3, { backup: false });
    assert.equal(statSync(secretFile).mode & 0o777, 0o600);

    // No temp files left behind
    const leftover = readdirSync(tmp).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftover, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. atomicWriteFile symlink handling (including dangling symlinks & loops)
// ---------------------------------------------------------------------------

test('atomicWriteFile writes through symlinks without replacing the link and preserves target mode', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-symlink-'));
  try {
    // Stow-style relative symlink: home/.zshrc -> ../dotfiles/zsh/.zshrc
    const homeDir = join(tmp, 'home');
    const stowDir = join(tmp, 'dotfiles', 'zsh');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(stowDir, { recursive: true });

    const realTarget = join(stowDir, '.zshrc');
    writeFileSync(realTarget, '# original\n', { mode: 0o600 });
    if (process.platform !== 'win32') {
      chmodSync(realTarget, 0o600);
    }

    const linkPath = join(homeDir, '.zshrc');
    symlinkSync('../dotfiles/zsh/.zshrc', linkPath);

    atomicWriteFile(linkPath, '# updated\n');

    assert.equal(lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(readlinkSync(linkPath), '../dotfiles/zsh/.zshrc');
    assert.equal(readFileSync(realTarget, 'utf8'), '# updated\n');
    assert.equal(readFileSync(linkPath, 'utf8'), '# updated\n');
    if (process.platform !== 'win32') {
      assert.equal(statSync(realTarget).mode & 0o777, 0o600);
    }

    // Chained symlinks: linkA -> linkB -> chainTarget
    const chainTarget = join(tmp, 'chain-target.txt');
    writeFileSync(chainTarget, 'v1\n');
    const linkB = join(tmp, 'linkB');
    const linkA = join(tmp, 'linkA');
    symlinkSync(chainTarget, linkB);
    symlinkSync('linkB', linkA);

    atomicWriteFile(linkA, 'v2\n');
    assert.equal(lstatSync(linkA).isSymbolicLink(), true);
    assert.equal(lstatSync(linkB).isSymbolicLink(), true);
    assert.equal(readFileSync(chainTarget, 'utf8'), 'v2\n');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('atomicWriteFile handles dangling symlinks deliberately and rejects symlink loops', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-dangling-'));
  try {
    // Dangling symlink pointing to non-existent nested target
    const linkPath = join(tmp, 'config-link.json');
    const targetPath = join(tmp, 'nested', 'target.json');
    symlinkSync(join('nested', 'target.json'), linkPath);

    assert.equal(lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(existsSync(linkPath), false);

    atomicWriteFile(linkPath, '{"created":true}\n', { mode: 0o600 });

    assert.equal(lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(existsSync(targetPath), true);
    assert.equal(readFileSync(linkPath, 'utf8'), '{"created":true}\n');
    assert.equal(readFileSync(targetPath, 'utf8'), '{"created":true}\n');
    if (process.platform !== 'win32') {
      assert.equal(statSync(targetPath).mode & 0o777, 0o600);
    }

    // Symlink loop throws ELOOP instead of hanging or replacing link
    const loopA = join(tmp, 'loop-a');
    const loopB = join(tmp, 'loop-b');
    symlinkSync(loopB, loopA);
    symlinkSync(loopA, loopB);

    assert.throws(
      () => atomicWriteFile(loopA, 'boom\n'),
      (err: NodeJS.ErrnoException) => err.code === 'ELOOP',
    );
    assert.equal(lstatSync(loopA).isSymbolicLink(), true);
    assert.equal(lstatSync(loopB).isSymbolicLink(), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Backup policy in updateJsoncPath + cline & t3code end-to-end
// ---------------------------------------------------------------------------

test('updateJsoncPath backs up only pre-entry state, respects backup:false, and skips backups on updates/removals', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-backup-'));
  try {
    const filePath = join(tmp, 'settings.json');
    writeFileSync(filePath, JSON.stringify({ providers: { other: { apiKey: 'other' } } }, null, 2) + '\n');

    // First insert of providers.adaption -> backs up pre-Adaption file
    const first = updateJsoncPath(filePath, ['providers', 'adaption'], { apiKey: 'secret-1' });
    assert.equal(first.changed, true);
    assert.ok(first.backupPath && existsSync(first.backupPath));
    assert.equal(readFileSync(first.backupPath, 'utf8').includes('secret-1'), false);

    // Second update of providers.adaption -> no backup
    const second = updateJsoncPath(filePath, ['providers', 'adaption'], { apiKey: 'secret-2' });
    assert.equal(second.changed, true);
    assert.equal(second.backupPath, undefined);

    // Removal of providers.adaption -> no backup (even if backup: true is passed)
    const removed = updateJsoncPath(filePath, ['providers', 'adaption'], undefined, { backup: true });
    assert.equal(removed.changed, true);
    assert.equal(removed.backupPath, undefined);

    const backups = readdirSync(tmp).filter((f) => f.includes('.adaption-backup-'));
    assert.equal(backups.length, 1);

    // Explicit backup: false on first insert still wins
    const file2 = join(tmp, 'nobackup.json');
    writeFileSync(file2, '{}\n');
    const noBak = updateJsoncPath(file2, ['providers', 'adaption'], { apiKey: 'secret-3' }, { backup: false });
    assert.equal(noBak.changed, true);
    assert.equal(noBak.backupPath, undefined);
    assert.equal(readdirSync(tmp).filter((f) => f.startsWith('nobackup.json.adaption-backup-')).length, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('cline and t3code end-to-end: after apply, apply again, remove, no file under HOME except api-key contains the key', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-e2e-'));
  const apiKey = 'pt_live_unique_storage_secret_987654321';
  try {
    // Seed pre-existing Cline and T3 Code configs without Adaption entries
    const clinePath = join(tmp, '.cline', 'data', 'settings', 'providers.json');
    mkdirSync(join(tmp, '.cline', 'data', 'settings'), { recursive: true });
    writeFileSync(
      clinePath,
      JSON.stringify({ version: 1, lastUsedProvider: 'anthropic', modes: {}, providers: { anthropic: {} } }, null, 2) + '\n',
    );

    const t3Path = join(tmp, '.t3', 'userdata', 'settings.json');
    mkdirSync(join(tmp, '.t3', 'userdata'), { recursive: true });
    writeFileSync(
      t3Path,
      JSON.stringify({ providerInstances: { existing: { driver: 'codex' } } }, null, 2) + '\n',
    );

    const ctx1 = makeCtx(tmp, apiKey, MODELS[0]);
    const keyPath = saveApiKey(ctx1.adapterDir, apiKey);

    // Apply #1
    const c1 = await clineAdapter.apply(ctx1);
    const t1 = await t3codeAdapter.apply(ctx1);
    assert.equal(c1.backupsCreated.length, 1);
    assert.equal(t1.backupsCreated.length, 1);

    // Apply #2 with changed defaultModel so files actually change
    const ctx2 = makeCtx(tmp, apiKey, MODELS[1]);
    const c2 = await clineAdapter.apply(ctx2);
    const t2 = await t3codeAdapter.apply(ctx2);
    assert.equal(c2.backupsCreated.length, 0);
    assert.equal(t2.backupsCreated.length, 0);

    // Remove both
    await clineAdapter.remove({ homeDir: tmp, cwd: tmp, adapterDir: ctx1.adapterDir, dryRun: false });
    await t3codeAdapter.remove({ homeDir: tmp, cwd: tmp, adapterDir: ctx1.adapterDir, dryRun: false });

    // Scan every file under temp HOME
    const filesWithKey = collectFiles(tmp).filter((f) => readFileSync(f, 'utf8').includes(apiKey));
    assert.deepEqual(filesWithKey, [keyPath]);

    // Also verify fresh HOME (no pre-existing cline/t3code files): 0 backups created and no key left
    const fresh = mkdtempSync(join(tmpdir(), 'adapter-storage-e2e-fresh-'));
    try {
      const fCtx1 = makeCtx(fresh, apiKey, MODELS[0]);
      const fKeyPath = saveApiKey(fCtx1.adapterDir, apiKey);
      const fc1 = await clineAdapter.apply(fCtx1);
      const ft1 = await t3codeAdapter.apply(fCtx1);
      assert.equal(fc1.backupsCreated.length, 0);
      assert.equal(ft1.backupsCreated.length, 0);

      const fCtx2 = makeCtx(fresh, apiKey, MODELS[1]);
      const fc2 = await clineAdapter.apply(fCtx2);
      const ft2 = await t3codeAdapter.apply(fCtx2);
      assert.equal(fc2.backupsCreated.length, 0);
      assert.equal(ft2.backupsCreated.length, 0);

      await clineAdapter.remove({ homeDir: fresh, cwd: fresh, adapterDir: fCtx1.adapterDir, dryRun: false });
      await t3codeAdapter.remove({ homeDir: fresh, cwd: fresh, adapterDir: fCtx1.adapterDir, dryRun: false });

      const freshFilesWithKey = collectFiles(fresh).filter((f) => readFileSync(f, 'utf8').includes(apiKey));
      assert.deepEqual(freshFilesWithKey, [fKeyPath]);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI setup -> sync -> remove --all --remove-key for cline and t3code leaves no key anywhere under HOME', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-cli-e2e-'));
  const apiKey = 'pt_live_cli_storage_secret_123456789';
  try {
    // Seed pre-existing configs so pre-Adaption backups are exercised too
    const clinePath = join(tmp, '.cline', 'data', 'settings', 'providers.json');
    mkdirSync(join(tmp, '.cline', 'data', 'settings'), { recursive: true });
    writeFileSync(clinePath, JSON.stringify({ version: 1, providers: { existing: {} } }, null, 2) + '\n');

    const t3Path = join(tmp, '.t3', 'userdata', 'settings.json');
    mkdirSync(join(tmp, '.t3', 'userdata'), { recursive: true });
    writeFileSync(t3Path, JSON.stringify({ providerInstances: { existing: {} } }, null, 2) + '\n');

    runCli(
      [
        'setup',
        '--api-key', apiKey,
        '--client', 'cline,t3code',
        '--model', 'glm-5.2,glm-5.3-flash',
        '--default-model', 'glm-5.2',
        '--offline',
        '--yes',
        '--json',
      ],
      tmp,
    );

    runCli(['sync', '--offline', '--json'], tmp);
    runCli(['remove', '--all', '--remove-key', '--json'], tmp);

    const filesWithKey = collectFiles(tmp).filter((f) => readFileSync(f, 'utf8').includes(apiKey));
    assert.deepEqual(filesWithKey, []);
    assert.equal(existsSync(getApiKeyPath(join(tmp, '.config', 'adaption-adapter'))), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. updateJsoncPath rejects malformed JSON before writing anything
// ---------------------------------------------------------------------------

test('updateJsoncPath throws the same parse error as readJsoncFile on malformed JSON without writing or backing up', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-malformed-'));
  try {
    for (const [name, badContent] of [
      ['broken.json', '{ "providers": { broken '],
      ['primitive.json', '123\n'],
      ['null.json', 'null\n'],
    ] as const) {
      const filePath = join(tmp, name);
      writeFileSync(filePath, badContent);

      let expectedMessage = '';
      assert.throws(
        () => readJsoncFile(filePath),
        (err: Error) => {
          expectedMessage = err.message;
          return err.message.includes(filePath);
        },
      );

      assert.throws(
        () => updateJsoncPath(filePath, ['providers', 'adaption'], { ok: true }),
        (err: Error) => err.message === expectedMessage,
      );

      assert.throws(
        () => updateJsoncPath(filePath, ['providers', 'adaption'], undefined),
        (err: Error) => err.message === expectedMessage,
      );

      // Untouched on disk and no backup created
      assert.equal(readFileSync(filePath, 'utf8'), badContent);
      assert.equal(readdirSync(tmp).filter((f) => f.startsWith(`${name}.adaption-backup-`)).length, 0);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. readState and readCustomClients throw on corrupt files & leave untouched
// ---------------------------------------------------------------------------

test('readState throws naming the file on corrupt state.json and leaves it untouched; missing file is fine', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-state-'));
  try {
    assert.deepEqual(readState(tmp), defaultState());

    const statePath = getStatePath(tmp);
    for (const bad of ['{ corrupt json', '', 'null', '[]', '{"clients": []}']) {
      writeFileSync(statePath, bad);
      assert.throws(
        () => readState(tmp),
        (err: Error) => err.message.includes(statePath),
      );
      assert.equal(readFileSync(statePath, 'utf8'), bad);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('readCustomClients throws naming the file on corrupt clients.json and leaves it untouched; missing file is fine', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-clients-'));
  try {
    assert.deepEqual(readCustomClients(tmp), []);

    const clientsPath = getCustomClientsPath(tmp);
    for (const bad of ['{ corrupt json', '', 'null', '[]', '{"version": 1, "clients": "nope"}']) {
      writeFileSync(clientsPath, bad);
      assert.throws(
        () => readCustomClients(tmp),
        (err: Error) => err.message.includes(clientsPath),
      );
      assert.equal(readFileSync(clientsPath, 'utf8'), bad);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Custom json-config client with {{apiKey}} writes as 0600
// ---------------------------------------------------------------------------

test('custom json-config client whose template contains {{apiKey}} writes config as 0600', { skip: process.platform === 'win32' }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-storage-custom-'));
  const apiKey = 'pt_live_custom_secret_555';
  try {
    const ctx = makeCtx(tmp, apiKey);

    // Nested {{apiKey}} in template on fresh file
    const secretClient = createCustomClientAdapter({
      id: 'secret-ide',
      name: 'Secret IDE',
      type: 'json-config',
      configPath: '~/.config/secret-ide/config.json',
      mergeKey: 'providers.adaption',
      template: {
        baseUrl: '{{baseUrl}}',
        auth: {
          headers: [{ name: 'Authorization', value: 'Bearer {{apiKey}}' }],
        },
      },
    });

    await secretClient.apply(ctx);
    const secretConfigPath = join(tmp, '.config', 'secret-ide', 'config.json');
    assert.equal(statSync(secretConfigPath).mode & 0o777, 0o600);

    // Pre-existing 0644 file gets tightened to 0600 when template has {{apiKey}}
    const existingPath = join(tmp, '.config', 'existing-ide', 'config.json');
    mkdirSync(join(tmp, '.config', 'existing-ide'), { recursive: true });
    writeFileSync(existingPath, '{"other": true}\n', { mode: 0o644 });
    chmodSync(existingPath, 0o644);

    const existingSecretClient = createCustomClientAdapter({
      id: 'existing-ide',
      name: 'Existing IDE',
      type: 'json-config',
      configPath: '~/.config/existing-ide/config.json',
      mergeKey: 'providers.adaption',
      template: {
        apiKey: '{{apiKey}}',
      },
    });

    await existingSecretClient.apply(ctx);
    assert.equal(statSync(existingPath).mode & 0o777, 0o600);

    // Non-secret custom json-config client preserves 0644
    const publicPath = join(tmp, '.config', 'public-ide', 'config.json');
    mkdirSync(join(tmp, '.config', 'public-ide'), { recursive: true });
    writeFileSync(publicPath, '{"other": true}\n', { mode: 0o644 });
    chmodSync(publicPath, 0o644);

    const publicClient = createCustomClientAdapter({
      id: 'public-ide',
      name: 'Public IDE',
      type: 'json-config',
      configPath: '~/.config/public-ide/config.json',
      mergeKey: 'providers.adaption',
      template: {
        baseUrl: '{{baseUrl}}',
        apiKeyEnv: 'ADAPTION_API_KEY',
      },
    });

    await publicClient.apply(ctx);
    assert.equal(statSync(publicPath).mode & 0o777, 0o644);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
