import { execFileSync, spawn } from 'node:child_process';

export const DEFAULT_APP_ORIGIN = 'https://adaptionlabs.ai';
export const API_KEY_SOURCE = 'adapter';

/** Builds the deep-link URL to create an API key with source attribution. */
export function buildCreateApiKeyUrl(source = API_KEY_SOURCE): string {
  const url = new URL('/app/settings', DEFAULT_APP_ORIGIN);
  url.searchParams.set('tab', 'api_keys');
  url.searchParams.set('create', '1');
  if (source) {
    url.searchParams.set('source', source);
    url.searchParams.set('utm_source', source);
  }
  return url.toString();
}

export function canOpenBrowser(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.CI) return false;
  if (platform === 'darwin' || platform === 'win32') return true;
  if (platform === 'linux') {
    return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  }
  return false;
}

/** Opens a URL in the user's default browser. Returns false when headless/SSH or launch fails. */
export function openUrlInBrowser(url: string): boolean {
  if (!canOpenBrowser()) return false;

  try {
    if (process.platform === 'darwin') {
      execFileSync('open', [url], { stdio: 'ignore', timeout: 5000 });
      return true;
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    const child = spawn('xdg-open', [url], {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
