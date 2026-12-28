import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { theme } from '../theme.js';
import type { ClientAdapter } from '../types.js';
import * as ui from '../ui.js';
import { clearClipboard, copyToClipboard } from '../utils/clipboard.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { backupFile, maskApiKey } from '../utils/fs.js';

const APP_USER_KEY =
  'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser';

export function resolveCursorStateDbPath(homeDir: string, platform = process.platform): string {
  const candidates =
    platform === 'darwin'
      ? [
          join(homeDir, 'Library', 'Application Support', 'Grok Build', 'User', 'globalStorage', 'state.vscdb'),
          join(homeDir, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
        ]
      : platform === 'win32'
        ? [
            join(process.env.APPDATA || join(homeDir, 'AppData', 'Roaming'), 'Grok Build', 'User', 'globalStorage', 'state.vscdb'),
            join(process.env.APPDATA || join(homeDir, 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
          ]
        : [
            join(homeDir, '.config', 'Grok Build', 'User', 'globalStorage', 'state.vscdb'),
            join(homeDir, '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
          ];
  return candidates.find((p) => existsSync(p)) ?? candidates[1];
}

interface CursorAppUser {
  openAIBaseUrl?: string;
  useOpenAIKey?: boolean;
  aiSettings?: {
    userAddedModels?: string[];
    modelOverrideEnabled?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

async function openSqlite(dbPath: string) {
  // Keep specifier dynamic so bundlers never strip the required `node:` prefix.
  const specifier = ['node', 'sqlite'].join(':');
  const mod = (await import(specifier)) as {
    DatabaseSync: new (path: string) => {
      prepare(sql: string): {
        get(...args: unknown[]): { value?: string } | undefined;
        run(...args: unknown[]): unknown;
      };
      close(): void;
    };
  };
  return new mod.DatabaseSync(dbPath);
}

/** Detects the main Cursor / Grok Build GUI process (ignoring crashpad handlers). */
export function detectRunningAppName(platform = process.platform): "Grok Build" | "Cursor" | null {
  if (platform === 'darwin') {
    try {
      execFileSync('pgrep', ['-f', '/Grok Build\.app/Contents/MacOS/Grok Build'], { stdio: 'ignore' });
      return 'Grok Build';
    } catch {
      // not running
    }
    try {
      execFileSync('pgrep', ['-f', '/Cursor\.app/Contents/MacOS/Cursor'], { stdio: 'ignore' });
      return 'Cursor';
    } catch {
      // not running
    }
    return null;
  }
  if (platform === 'linux') {
    try {
      execFileSync('pgrep', ['-x', 'cursor'], { stdio: 'ignore' });
      return 'Cursor';
    } catch {
      return null;
    }
  }
  return null;
}

function detectInstalledAppName(): "Grok Build" | "Cursor" | null {
  if (process.platform === 'darwin') {
    if (existsSync('/Applications/Grok Build.app')) return 'Grok Build';
    if (existsSync('/Applications/Cursor.app')) return 'Cursor';
  }
  return null;
}

function quitAppGracefully(appName: "Grok Build" | "Cursor"): boolean {
  if (process.platform === 'darwin') {
    try {
      execFileSync('osascript', ['-e', `tell application "${appName}" to quit`], {
        stdio: 'ignore',
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function launchApp(appName: "Grok Build" | "Cursor"): boolean {
  if (process.platform === 'darwin') {
    try {
      execFileSync('open', ['-a', appName], { stdio: 'ignore', timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function waitForAppExit(timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!detectRunningAppName()) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return !detectRunningAppName();
}

export const cursorAdapter: ClientAdapter = {
  id: 'cursor',
  name: 'Cursor (Grok Build)',
  description: 'Cursor / Grok Build IDE (registers models + guided API Key / Base URL setup)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    const dbPath = resolveCursorStateDbPath(homeDir);
    const byCursor = detectByBinaryOrPaths('cursor', [dbPath, join(homeDir, '.cursor')]);
    if (byCursor.installed) return byCursor;
    return detectByBinaryOrPaths('grok', []);
  },

  async apply(ctx) {
    const dbPath = resolveCursorStateDbPath(ctx.homeDir);
    const modelIds = ctx.models.map((m) => m.id);
    const dbExists = existsSync(dbPath);
    let writeDb = dbExists && !ctx.dryRun;
    let appName: "Grok Build" | "Cursor" | null = detectRunningAppName() ?? detectInstalledAppName();

    // Electron keeps state.vscdb in memory and overwrites disk edits when it quits.
    // In interactive mode, ensure the app is closed before registering models in state.vscdb.
    if (ctx.interactive && dbExists) {
      let running = detectRunningAppName();
      while (running) {
        appName = running;
        ui.log.warn(
          `${running} is currently running — close it first so your new Adaption models are saved cleanly.`,
        );
        const action = await ui.select({
          message: `Close ${running} before registering models?`,
          options: [
            ...(process.platform === "darwin"
              ? [{ value: "quit" as const, label: `Quit ${running} now and reopen after`, hint: "recommended" }]
              : []),
            { value: "wait" as const, label: `I will quit ${running} myself — check again` },
            { value: "manual" as const, label: "Leave it open and walk me through manual steps" },
          ],
        });
        if (ui.isCancel(action)) {
          ui.cancel('Setup cancelled.');
          process.exit(0);
        }
        if (action === 'manual') {
          writeDb = false;
          break;
        }
        if (action === 'quit') {
          const spin = ui.spinner();
          spin.start(`Quitting ${running}...`);
          quitAppGracefully(running);
          const exited = await waitForAppExit(10_000);
          if (exited) {
            spin.stop(`${running} closed cleanly.`);
            running = null;
          } else {
            spin.stop(theme.warn(`${running} is still running (check for unsaved dialogs).`));
            running = detectRunningAppName();
          }
        } else {
          running = detectRunningAppName();
          if (running) {
            ui.log.info(`${running} is still running — quit it (Cmd+Q) then choose check again.`);
          }
        }
      }
    }

    const backups: string[] = [];
    const filesWritten: string[] = [];
    const managed = new Set(ctx.previousState?.managedModels ?? []);

    if (writeDb) {
      const db = await openSqlite(dbPath);
      try {
        const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(APP_USER_KEY);
        const appUser: CursorAppUser = row?.value ? (JSON.parse(row.value) as CursorAppUser) : {};
        const alreadyHasAdaption =
          typeof appUser.openAIBaseUrl === 'string' &&
          (appUser.openAIBaseUrl === ctx.baseUrl || appUser.openAIBaseUrl.includes('adaptionlabs.ai'));

        appUser.openAIBaseUrl = ctx.baseUrl;
        appUser.useOpenAIKey = true;

        const aiSettings = (appUser.aiSettings ?? {}) as NonNullable<CursorAppUser['aiSettings']>;
        const existingAdded = Array.isArray(aiSettings.userAddedModels)
          ? aiSettings.userAddedModels
          : [];
        const existingEnabled = Array.isArray(aiSettings.modelOverrideEnabled)
          ? aiSettings.modelOverrideEnabled
          : [];

        for (const id of modelIds) {
          if (!existingAdded.includes(id)) managed.add(id);
        }
        aiSettings.userAddedModels = Array.from(new Set([...existingAdded, ...modelIds]));
        aiSettings.modelOverrideEnabled = Array.from(new Set([...existingEnabled, ...modelIds]));
        appUser.aiSettings = aiSettings;

        const serialized = JSON.stringify(appUser);
        if (!row || serialized !== row.value) {
          if (!alreadyHasAdaption) {
            const b = backupFile(dbPath);
            if (b) backups.push(b);
          }
          if (row) {
            db.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(serialized, APP_USER_KEY);
          } else {
            db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(APP_USER_KEY, serialized);
          }
        }
      } finally {
        db.close();
      }
      filesWritten.push(dbPath);
    } else if (dbExists && ctx.dryRun) {
      filesWritten.push(dbPath);
    }

    // Guided 2-step blocking clipboard walkthrough in interactive mode:
    // Newer Cursor / Grok Build builds store BYOK API key & Base URL in an encrypted
    // internal store, so we copy each value to the clipboard in sequence while the user pastes.
    if (ctx.interactive) {
      if (appName) {
        const opened = launchApp(appName);
        if (opened) {
          ui.log.success(`Opened ${appName}.`);
        }
      }

      const pasteShortcut = process.platform === "darwin" ? "Cmd+V" : "Ctrl+V";
      const settingsShortcut = process.platform === "darwin" ? "Cmd+," : "Ctrl+,";
      let touchedClipboard = false;

      // Step 1: Copy API Key
      const keyCopied = copyToClipboard(ctx.apiKey);
      touchedClipboard ||= keyCopied;
      const step1Lines: string[] = [];
      if (keyCopied) {
        step1Lines.push(
          `${theme.sage("✓")} Adaption API key (${theme.muted(maskApiKey(ctx.apiKey))}) ${theme.sky("copied to clipboard")}.`,
          "",
        );
      }
      step1Lines.push(
        `1. In Cursor (Grok Build), open ${theme.sky(`Settings (${settingsShortcut}) → Models → API Keys`)}.`,
        `2. Turn ${theme.sage("On")} ${theme.bold("Use OpenAI-Compatible API Key")}.`,
        `3. Paste (${theme.sky(pasteShortcut)}) into ${theme.bold("OpenAI-Compatible API Key")}.`,
      );
      ui.note(step1Lines.join('\n'), 'Cursor (Grok Build) — Step 1 of 2: API key');

      let step1Done = false;
      while (!step1Done) {
        const next = await ui.confirm({
          message: 'Pasted the API key? Continue to copy the Base URL:',
          active: 'Next — copy Base URL',
          inactive: 'Copy API key again',
          initialValue: true,
        });
        if (ui.isCancel(next)) {
          if (touchedClipboard) clearClipboard();
          ui.cancel('Setup cancelled.');
          process.exit(0);
        }
        if (next) {
          step1Done = true;
        } else {
          const ok = copyToClipboard(ctx.apiKey);
          touchedClipboard ||= ok;
          ui.log.info(ok ? `Copied API key (${maskApiKey(ctx.apiKey)}) to clipboard.` : "Clipboard unavailable.");
        }
      }

      // Step 2: Copy Base URL
      const urlCopied = copyToClipboard(ctx.baseUrl);
      touchedClipboard ||= urlCopied;
      const step2Lines: string[] = [];
      if (urlCopied) {
        step2Lines.push(
          `${theme.sage("✓")} Base URL (${theme.sky(ctx.baseUrl)}) ${theme.sky("copied to clipboard")}.`,
          "",
        );
      }
      step2Lines.push(
        `1. Paste (${theme.sky(pasteShortcut)}) into ${theme.bold("OpenAI-Compatible Base URL")}.`,
      );
      if (writeDb) {
        step2Lines.push(
          `2. Your ${modelIds.length} selected model(s) are registered in the model list above (${theme.muted(modelIds.join(", "))}).`,
        );
      } else {
        step2Lines.push(
          `2. Add custom model(s) in the model list above: ${theme.sky(modelIds.join(", "))}.`,
        );
      }
      ui.note(step2Lines.join('\n'), 'Cursor (Grok Build) — Step 2 of 2: Base URL');

      let step2Done = false;
      while (!step2Done) {
        const choice = await ui.select({
          message: 'Finished pasting the Base URL in Cursor (Grok Build)?',
          options: [
            { value: 'done' as const, label: 'Yes, continue' },
            { value: 'copy-url' as const, label: 'Copy Base URL again' },
            { value: 'copy-key' as const, label: 'Copy API key again' },
          ],
        });
        if (ui.isCancel(choice)) {
          if (touchedClipboard) clearClipboard();
          ui.cancel('Setup cancelled.');
          process.exit(0);
        }
        if (choice === 'done') {
          step2Done = true;
        } else if (choice === 'copy-url') {
          const ok = copyToClipboard(ctx.baseUrl);
          touchedClipboard ||= ok;
          ui.log.info(ok ? `Copied Base URL (${ctx.baseUrl}) to clipboard.` : "Clipboard unavailable.");
        } else {
          const ok = copyToClipboard(ctx.apiKey);
          touchedClipboard ||= ok;
          ui.log.info(ok ? `Copied API key (${maskApiKey(ctx.apiKey)}) to clipboard.` : "Clipboard unavailable.");
        }
      }

      if (touchedClipboard) {
        clearClipboard();
        ui.log.info('Cleared clipboard.');
      }
    }

    const notes: string[] = [];
    if (!dbExists) {
      notes.push(
        `Cursor state database not found at ${dbPath}. Set OpenAI-Compatible Base URL to ${ctx.baseUrl} in Settings -> Models -> API Keys.`,
      );
    } else if (writeDb || ctx.dryRun) {
      notes.push(`Registered ${modelIds.length} model(s) in Cursor (Grok Build).`);
      if (!ctx.interactive) {
        const running = detectRunningAppName();
        if (running) {
          notes.push(
            `Warning: ${running} was running during write — quit ${running} and re-run \`adapter sync\` so models persist.`,
          );
        }
        notes.push(
          `In Settings -> Models -> API Keys, enable OpenAI-Compatible API Key, paste your key, and set Base URL to ${ctx.baseUrl}.`,
        );
      }
    } else {
      notes.push('Completed Cursor (Grok Build) setup via guided walkthrough.');
    }

    return {
      clientId: this.id,
      filesWritten,
      backupsCreated: backups,
      managedModels: [...managed],
      notes,
    };
  },

  async remove(ctx) {
    const dbPath = resolveCursorStateDbPath(ctx.homeDir);
    if (!existsSync(dbPath)) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }

    const managed = new Set(ctx.previousState?.managedModels ?? []);
    let clearedBaseUrl = false;
    let removedModels = 0;
    const db = await openSqlite(dbPath);
    try {
      const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(APP_USER_KEY);
      if (row?.value) {
        const appUser = JSON.parse(row.value) as CursorAppUser;
        if (
          typeof appUser.openAIBaseUrl === 'string' &&
          (appUser.openAIBaseUrl === ctx.baseUrl || appUser.openAIBaseUrl.includes('adaptionlabs.ai'))
        ) {
          delete appUser.openAIBaseUrl;
          appUser.useOpenAIKey = false;
          clearedBaseUrl = true;
        }
        const aiSettings = appUser.aiSettings;
        if (aiSettings) {
          const added = aiSettings.userAddedModels ?? [];
          removedModels = added.filter((id) => managed.has(id)).length;
          if (removedModels > 0) {
            aiSettings.userAddedModels = added.filter((id) => !managed.has(id));
            aiSettings.modelOverrideEnabled = (aiSettings.modelOverrideEnabled ?? []).filter(
              (id) => !managed.has(id),
            );
          }
        }
        if (!ctx.dryRun && (clearedBaseUrl || removedModels > 0)) {
          db.prepare('UPDATE ItemTable SET value = ? WHERE key = ?').run(
            JSON.stringify(appUser),
            APP_USER_KEY,
          );
        }
      }
    } finally {
      db.close();
    }

    if (!clearedBaseUrl && removedModels === 0) {
      return { clientId: this.id, filesModified: [], filesRemoved: [], notes: [] };
    }

    return {
      clientId: this.id,
      filesModified: [dbPath],
      filesRemoved: [],
      notes: [
        ...(clearedBaseUrl ? ['Cleared the Adaption base URL in Cursor state.vscdb.'] : []),
        ...(removedModels > 0 ? [`Removed ${removedModels} Adaption model(s) from Cursor.`] : []),
        'Also clear OpenAI-Compatible API Key / Base URL in Settings -> Models -> API Keys if set.',
      ],
    };
  },
};
