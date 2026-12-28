import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { ClientAdapter } from '../types.js';
import { detectByBinaryOrPaths } from '../utils/detect.js';
import { ensureDir, updateJsoncPath } from '../utils/fs.js';
import { buildPiModels } from './pi.js';

const PROVIDER_KEY = 'Adaption';

/**
 * Resolves the Pi Roam per-server config root (`.../pi/server`).
 * Matches `@earendil-works/pi-env` path rules:
 * - macOS & Windows: `<home>/.config/pi/server` (macOS intentionally ignores XDG_CONFIG_HOME)
 * - Linux / other POSIX: `<XDG_CONFIG_HOME || <home>/.config>/pi/server`
 */
export function resolvePiRoamConfigRoot(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'darwin' || platform === 'win32') {
    return join(homeDir, '.config', 'pi', 'server');
  }
  const xdg = env.XDG_CONFIG_HOME;
  const configBase = xdg && isAbsolute(xdg) ? xdg : join(homeDir, '.config');
  return join(configBase, 'pi', 'server');
}

/**
 * Resolves the Pi Roam Pis data root (`.../pis`), where each Pi instance has a folder
 * (alongside hidden `.name.secrets-key-*` vault folders which must be ignored).
 */
export function resolvePiRoamDataRoot(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'darwin') {
    return join(homeDir, 'Library', 'Application Support', 'Pi', 'pis');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    const base =
      localAppData && isAbsolute(localAppData) ? localAppData : join(homeDir, 'AppData', 'Local');
    return join(base, 'Pi', 'pis');
  }
  const xdg = env.XDG_DATA_HOME;
  const dataBase = xdg && isAbsolute(xdg) ? xdg : join(homeDir, '.local', 'share');
  return join(dataBase, 'pi', 'pis');
}

function listSubdirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/**
 * Discovers Pi Roam instance names from both the data directory and config directory,
 * defaulting to `['default']` when none exist yet.
 */
export function discoverPiRoamInstances(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const names = new Set<string>([
    ...listSubdirs(resolvePiRoamDataRoot(homeDir, platform, env)),
    ...listSubdirs(resolvePiRoamConfigRoot(homeDir, platform, env)),
  ]);
  if (names.size === 0) return ['default'];
  return Array.from(names).sort((a, b) => {
    if (a === 'default') return -1;
    if (b === 'default') return 1;
    return a.localeCompare(b);
  });
}

export function resolvePiRoamModelsPaths(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const configRoot = resolvePiRoamConfigRoot(homeDir, platform, env);
  return discoverPiRoamInstances(homeDir, platform, env).map((name) =>
    join(configRoot, name, 'models.json'),
  );
}

export const piRoamAdapter: ClientAdapter = {
  id: 'pi-roam',
  name: 'Pi Roam',
  description: 'Pi Roam server (~/.config/pi/server/<name>/models.json, OpenAI Responses API)',
  mechanism: 'config',
  supportsAlias: false,

  detect(homeDir) {
    const paths = [
      resolvePiRoamDataRoot(homeDir),
      resolvePiRoamConfigRoot(homeDir),
    ];
    if (process.platform === 'darwin') {
      paths.unshift('/Applications/Pi Roam.app', join(homeDir, 'Applications', 'Pi Roam.app'));
    }
    return detectByBinaryOrPaths('pi-roam', paths);
  },

  async apply(ctx) {
    const modelsPaths = resolvePiRoamModelsPaths(ctx.homeDir);
    const provider = {
      baseUrl: ctx.baseUrl,
      api: 'openai-responses',
      apiKey: '$ADAPTION_API_KEY',
      models: buildPiModels(ctx.models),
    };

    const filesWritten: string[] = [];
    const backupsCreated: string[] = [];

    for (const modelsPath of modelsPaths) {
      if (!ctx.dryRun) {
        // Pi Roam refuses config directories writable by others or a shared group (e.g. macOS `staff`).
        ensureDir(join(modelsPath, '..'), 0o700);
      }
      const { backupPath } = updateJsoncPath(modelsPath, ['providers', PROVIDER_KEY], provider, {
        dryRun: ctx.dryRun,
        mode: 0o600,
        initialContent: {
          providers: {},
        },
      });
      filesWritten.push(modelsPath);
      if (backupPath) backupsCreated.push(backupPath);
    }

    return {
      clientId: this.id,
      filesWritten,
      backupsCreated,
      notes: [
        `Pi Roam watches models.json live — Adaption (${ctx.models.length} model${ctx.models.length === 1 ? '' : 's'}) will appear in Global Settings and the model picker automatically.`,
        `Verify with \`pi-roam config check\`. Pi Roam resolves \`$ADAPTION_API_KEY\` from your login shell startup files.`,
      ],
    };
  },

  async remove(ctx) {
    const candidates = new Set<string>([
      ...resolvePiRoamModelsPaths(ctx.homeDir),
      ...(ctx.previousState?.files ?? []),
    ]);

    const filesModified: string[] = [];
    for (const modelsPath of candidates) {
      if (!existsSync(modelsPath)) continue;
      const { changed } = updateJsoncPath(modelsPath, ['providers', PROVIDER_KEY], undefined, {
        dryRun: ctx.dryRun,
        mode: 0o600,
      });
      if (changed) filesModified.push(modelsPath);
    }

    return {
      clientId: this.id,
      filesModified,
      filesRemoved: [],
      notes:
        filesModified.length > 0
          ? [`Removed providers.${PROVIDER_KEY} from ${filesModified.join(', ')}.`]
          : [],
    };
  },
};
