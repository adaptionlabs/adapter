import { execFileSync } from 'node:child_process';

interface ClipboardCommand {
  cmd: string;
  args: string[];
}

function candidateCommands(platform = process.platform): ClipboardCommand[] {
  if (platform === 'darwin') {
    return [{ cmd: 'pbcopy', args: [] }];
  }
  if (platform === 'win32') {
    return [{ cmd: 'clip', args: [] }];
  }
  return [
    { cmd: 'wl-copy', args: [] },
    { cmd: 'xclip', args: ['-selection', 'clipboard'] },
    { cmd: 'xsel', args: ['--clipboard', '--input'] },
  ];
}

/**
 * Copies text to the OS clipboard via stdin (never passes secrets as CLI args).
 * Returns true if a clipboard helper succeeded.
 */
export function copyToClipboard(text: string): boolean {
  for (const { cmd, args } of candidateCommands()) {
    try {
      execFileSync(cmd, args, {
        input: text,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 3000,
      });
      return true;
    } catch {
      // try next clipboard backend
    }
  }
  return false;
}

export function clearClipboard(): void {
  copyToClipboard('');
}
