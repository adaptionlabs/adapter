import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ensureShellRcSourced,
  removeShellRcBlock,
  writeEnvWrapper,
  writeShellIntegrationFiles,
} from '../src/shell.js';
import { defaultState, saveApiKey } from '../src/state.js';

test('env wrapper loads 0600 key, sets env vars, and avoids PATH recursion', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-shell-'));
  try {
    const adapterDir = join(tmp, 'adapter');
    const fakeBin = join(tmp, 'fake-bin');
    saveApiKey(adapterDir, 'pt_live_secret_999');

    // Create a fake target binary `claude` that prints its env & args
    const fakeClaude = join(fakeBin, 'claude');
    const fs = { mkdirSync: (p: string) => execFileSync('mkdir', ['-p', p]) };
    fs.mkdirSync(fakeBin);
    writeFileSync(
      fakeClaude,
      '#!/usr/bin/env sh\nprintf "TOKEN=%s BASE=%s MODEL=%s ARGS=%s\n" "$ANTHROPIC_AUTH_TOKEN" "$ANTHROPIC_BASE_URL" "$ANTHROPIC_MODEL" "$*"\n',
    );
    chmodSync(fakeClaude, 0o755);

    const wrapperPath = writeEnvWrapper({
      adapterDir,
      wrapperName: 'claude', // same name as target binary to test recursion guard!
      targetBinary: 'claude',
      apiKeyEnvVars: ['ANTHROPIC_AUTH_TOKEN'],
      env: {
        ANTHROPIC_BASE_URL: 'https://api.prod.adaptionlabs.ai/api',
        ANTHROPIC_MODEL: 'glm-5.2',
      },
    });

    // Put wrapper bin dir BEFORE fakeBin in PATH — wrapper must strip its own bin dir
    const out = execFileSync(wrapperPath, ["--version", "hello"], {
      env: {
        PATH: `${join(adapterDir, "bin")}:${fakeBin}:/usr/bin:/bin`,
      },
      encoding: 'utf8',
    });

    assert.equal(
      out.trim(),
      'TOKEN=pt_live_secret_999 BASE=https://api.prod.adaptionlabs.ai/api MODEL=glm-5.2 ARGS=--version hello',
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('shell rc integration is idempotent and cleanly removable', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'adapter-rc-'));
  try {
    const adapterDir = join(tmp, 'adapter');
    const zshrc = join(tmp, '.zshrc');
    writeFileSync(zshrc, 'export EDITOR=nvim\n');

    const state = defaultState();
    state.clients.claude = {
      id: 'claude',
      configuredAt: '2026-01-01T00:00:00Z',
      files: [],
      wrapperPath: join(adapterDir, 'bin', 'claude-adaption'),
      aliasName: 'claude',
      targetBinary: 'claude',
    };

    const { posixPath, fishPath } = writeShellIntegrationFiles(adapterDir, state);
    assert.match(readFileSync(posixPath, 'utf8'), /alias claude=/);
    assert.match(readFileSync(fishPath, 'utf8'), /alias claude /);

    const r1 = ensureShellRcSourced(zshrc, 'zsh', adapterDir);
    assert.equal(r1.modified, true);
    const r2 = ensureShellRcSourced(zshrc, 'zsh', adapterDir);
    assert.equal(r2.modified, false);

    const removed = removeShellRcBlock(zshrc);
    assert.equal(removed, true);
    assert.equal(readFileSync(zshrc, 'utf8').trim(), 'export EDITOR=nvim');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
